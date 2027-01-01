import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { api, AbyError, ownerFor } from '$lib/server/errors';
import { getRepository } from '$lib/server/repository';
import { artifactUrl, uploadWasabiArtifact } from '$lib/server/storage';
import { preferredCoverCandidate } from '$lib/server/image-candidates';
import type { RequestHandler } from './$types';

const execFileAsync = promisify(execFile);
const CACHE_DIR = join(tmpdir(), 'aby-cover-cache');
const CACHE_CONTROL = 'public, max-age=604800, stale-while-revalidate=2592000';
const ALLOWED_HOSTS = ['i.discogs.com', 'coverartarchive.org', 'archive.org', 'upload.wikimedia.org', 'mzstatic.com'];

// Concurrency semaphore so Gallery burst loads (100+ covers at once) never saturate
// upstream Discogs/Wasabi rate limits or spawn dozens of parallel ffmpeg processes.
const MAX_CONCURRENT_JOBS = 4;
let activeJobs = 0;
const waitQueue: Array<() => void> = [];
const inflight = new Map<string, Promise<{ bytes: Uint8Array; contentType: string } | null>>();

function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeJobs += 1;
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeJobs -= 1;
          const next = waitQueue.shift();
          if (next) next();
        });
    };
    if (activeJobs < MAX_CONCURRENT_JOBS) run();
    else waitQueue.push(run);
  });
}

const imageTypes: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

function parseWidthBucket(raw: string | null): 64 | 360 | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n <= 96) return 64;
  if (n <= 420) return 360;
  return null;
}

async function readCached(filePath: string): Promise<Uint8Array | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0) return null;
    return await readFile(filePath);
  } catch {
    return null;
  }
}

async function resizeToJpeg(inputPath: string, outputPath: string, width: number): Promise<boolean> {
  try {
    await execFileAsync('ffmpeg', [
      '-v', 'error', '-y',
      '-i', inputPath,
      '-vf', `scale='min(${width},iw)':-2`,
      '-frames:v', '1',
      '-q:v', width <= 64 ? '5' : '4',
      outputPath
    ], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

// In-memory TTL cache for assetId -> preferred cover candidate so Gallery burst loads
// serve straight from /tmp/aby-cover-cache with ZERO Postgres queries.
type CachedCoverEntry = {
  candidate: ReturnType<typeof preferredCoverCandidate> | null;
  expiresAt: number;
};
const COVER_META_TTL_MS = 10 * 60 * 1000;
const COVER_META_MAX_ENTRIES = 6000;
const coverMetaCache = new Map<string, CachedCoverEntry>();

function getCachedCandidate(key: string): CachedCoverEntry | undefined {
  const entry = coverMetaCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    coverMetaCache.delete(key);
    return undefined;
  }
  return entry;
}

function setCachedCandidate(key: string, candidate: ReturnType<typeof preferredCoverCandidate> | null): void {
  if (coverMetaCache.size >= COVER_META_MAX_ENTRIES) {
    const oldestKey = coverMetaCache.keys().next().value;
    if (oldestKey) coverMetaCache.delete(oldestKey);
  }
  coverMetaCache.set(key, { candidate, expiresAt: Date.now() + COVER_META_TTL_MS });
}

export const GET: RequestHandler = async (event) => {
  const ownerId = ownerFor(event);
  const assetId = event.params.id;
  const cacheKey = `${ownerId}:${assetId}`;
  const cachedEntry = getCachedCandidate(cacheKey);
  let candidate: ReturnType<typeof preferredCoverCandidate> | null | undefined;
  if (cachedEntry) {
    candidate = cachedEntry.candidate;
  } else {
    const asset = await getRepository().getAsset(ownerId, assetId);
    if (!asset) throw new AbyError('asset_not_found', 'Asset not found', 404);
    candidate = preferredCoverCandidate(asset.canonicalMetadata.imageCandidates) ?? null;
    setCachedCandidate(cacheKey, candidate);
  }
  if (!candidate) return new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=300' } });

  const widthBucket = parseWidthBucket(event.url.searchParams.get('w'));
  const objectKey = candidate.provenance?.artifactObjectKey;
  const isManualUpload = candidate.authority === 'manual-upload' && typeof objectKey === 'string';
  const sourceId = isManualUpload ? `wasabi:${objectKey}` : candidate.url;
  const origHash = createHash('sha256').update(sourceId).digest('hex').slice(0, 24);
  const etag = `"${origHash}${widthBucket ? `-w${widthBucket}` : ''}"`;

  if (event.request.headers.get('if-none-match') === etag) {
    return new Response(null, {
      status: 304,
      headers: { etag, 'cache-control': CACHE_CONTROL }
    });
  }

  await mkdir(CACHE_DIR, { recursive: true });
  const origPath = join(CACHE_DIR, `${origHash}.img`);
  const metaPath = join(CACHE_DIR, `${origHash}.ct`);
  const thumbPath = widthBucket ? join(CACHE_DIR, `${origHash}-w${widthBucket}.jpg`) : null;

  // Fast path: resized thumbnail already cached on disk
  if (thumbPath) {
    const cachedThumb = await readCached(thumbPath);
    if (cachedThumb) {
      return new Response(cachedThumb, {
        headers: { 'content-type': 'image/jpeg', etag, 'cache-control': CACHE_CONTROL }
      });
    }
  }

  // Ensure original bytes are cached on disk (throttled + deduplicated across burst requests)
  let origBytes = await readCached(origPath);
  let origContentType = 'image/jpeg';
  if (origBytes) {
    try { origContentType = (await readFile(metaPath, 'utf8')).trim() || 'image/jpeg'; } catch {}
  } else {
    let fetchUrl: string;
    if (isManualUpload) {
      const signed = await artifactUrl(objectKey, String(candidate.provenance?.contentType || 'image/jpeg'));
      fetchUrl = signed.url;
    } else {
      const source = new URL(candidate.url);
      if (!ALLOWED_HOSTS.some((host) => source.hostname === host || source.hostname.endsWith(`.${host}`))) {
        return new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=300' } });
      }
      fetchUrl = source.toString();
    }

    let pending = inflight.get(origHash);
    if (!pending) {
      pending = withSlot(async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const response = await fetch(fetchUrl, {
              headers: { accept: 'image/avif,image/webp,image/jpeg,image/png', 'user-agent': 'Aby/0.1.0 (https://aby.zztt.org)' },
              signal: AbortSignal.timeout(20_000)
            });
            const ct = response.headers.get('content-type') ?? '';
            if (response.ok && ct.startsWith('image/')) {
              const bytes = new Uint8Array(await response.arrayBuffer());
              if (bytes.length > 0) {
                await writeFile(origPath, bytes).catch(() => {});
                await writeFile(metaPath, ct).catch(() => {});
                return { bytes, contentType: ct };
              }
            }
          } catch {
            // retry once on transient network/rate-limit error
          }
          if (attempt === 0) await new Promise((r) => setTimeout(r, 450));
        }
        return null;
      }).finally(() => inflight.delete(origHash));
      inflight.set(origHash, pending);
    }

    const fetched = await pending;
    if (!fetched) {
      return new Response(null, {
        status: 302,
        headers: { location: fetchUrl, 'cache-control': 'private, max-age=300', 'referrer-policy': 'no-referrer' }
      });
    }
    origBytes = fetched.bytes;
    origContentType = fetched.contentType;
  }

  if (thumbPath && widthBucket) {
    const thumbKey = `${origHash}-w${widthBucket}`;
    let thumbPending = inflight.get(thumbKey);
    if (!thumbPending) {
      thumbPending = withSlot(async () => {
        const ok = await resizeToJpeg(origPath, thumbPath, widthBucket);
        if (!ok) return null;
        const tb = await readCached(thumbPath);
        return tb ? { bytes: tb, contentType: 'image/jpeg' } : null;
      }).finally(() => inflight.delete(thumbKey));
      inflight.set(thumbKey, thumbPending);
    }
    const thumbResult = await thumbPending;
    if (thumbResult) {
      return new Response(thumbResult.bytes, {
        headers: { 'content-type': 'image/jpeg', etag, 'cache-control': CACHE_CONTROL }
      });
    }
  }

  return new Response(origBytes, {
    headers: { 'content-type': origContentType, etag, 'cache-control': CACHE_CONTROL }
  });
};

export const POST: RequestHandler = (event) => api('asset.cover.upload', async () => {
  const ownerId = ownerFor(event);
  const item = await getRepository().getCatalogItem(ownerId, event.params.id);
  if (!item) throw new AbyError('asset_not_found', 'Asset not found', 404);
  const form = await event.request.formData();
  const file = form.get('cover');
  if (!(file instanceof File)) throw new AbyError('cover_missing', 'Choose an image file', 400);
  const suffix = imageTypes[file.type];
  if (!suffix) throw new AbyError('cover_type_invalid', 'Cover must be JPEG, PNG or WebP', 415);
  if (!file.size || file.size > 10 * 1024 * 1024) throw new AbyError('cover_size_invalid', 'Cover must be between 1 byte and 10 MB', 413);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  const directory = await mkdtemp(join(tmpdir(), 'aby-cover-'));
  const localPath = join(directory, `cover${suffix}`);
  const objectKey = `aby/_artwork/${item.asset.id}/${digest}${suffix}`;
  try {
    await writeFile(localPath, bytes, { flag: 'wx' });
    await uploadWasabiArtifact(objectKey, localPath, file.type);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const prior = item.asset.canonicalMetadata.imageCandidates?.filter((candidate) => candidate.authority !== 'manual-upload') ?? [];
  const updated = await getRepository().mergeCanonicalMetadata(ownerId, item.asset.id, {
    imageCandidates: [{
      authority: 'manual-upload', url: `/api/assets/${item.asset.id}/cover?v=${digest.slice(0, 16)}`, kind: 'cover', exactRelease: true,
      sourceId: digest,
      provenance: { artifactObjectKey: objectKey, contentType: file.type, originalFilename: file.name || `cover${extname(localPath)}` }
    }, ...prior]
  });
  coverMetaCache.delete(`${ownerId}:${item.asset.id}`);
  return { item: updated };
});
