#!/usr/bin/env bun
/**
 * Canonical single-album migration runner for Aby (run from /opt/apps/aby on Hetzner):
 *   cd /opt/apps/aby && /home/zz/.bun/bin/bun --env-file=.env scripts/migrate-ref-album.ts \
 *     --source "ref/12/Mastri Leoninus e Perotinus/Notre Dame Organa 01 - Leonin - Viderunt Omnes.mp3" \
 *     --collection "12" \
 *     --creator "Léonin & Pérotin" \
 *     --work "Notre Dame Organa"
 *
 * Automatically:
 *  1. Runs Aby's inspectWasabiSource (ffprobe, SHA-256, AcoustID, MusicBrainz, Cover Art Archive, Wikidata)
 *  2. Enriches with Discogs (cover art, performers/credits, recording companies, formats, mics/technique notes, genres/styles)
 *  3. 4-tier Cover Art Waterfall if no cover yet:
 *       Tier 1: Discogs / Cover Art Archive
 *       Tier 2: Local cover scan in source ref/ folder (cover.jpg, front.jpg, fr.jpg, copertina fronte.jpg, *.jpg/*.png) -> copied to canonical aby/aud/.../cover.<ext>
 *       Tier 3: Apple Music / iTunes Search API (600x600bb.jpg)
 *       Tier 4: Embedded ID3/MP4 artwork extracted via ffmpeg -> uploaded to aby/aud/.../cover.jpg
 *  4. Promotes all album tracks to canonical aby/aud/... with byte & SHA-256 verification
 *  5. Commits Work -> Album -> Recordings -> Assets into Aby PostgreSQL
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { inspectWasabiSource } from '../apps/web/src/lib/server/ingest';
import { searchDiscogsRelease, getDiscogsRelease } from '../apps/web/src/lib/server/discogs';
import { applyDiscogsToIngestPreview } from '../apps/web/src/lib/server/ingest-discogs';
import { promoteIngestCandidate } from '../apps/web/src/lib/server/promotion';
import { getRepository } from '../apps/web/src/lib/server/repository';
import {
  copyWasabiSupplementalObject,
  downloadWasabiSourceObject,
  listWasabiSupplementalFiles,
  uploadWasabiArtifact
} from '../apps/web/src/lib/server/storage';
import { readConfig } from '../apps/web/src/lib/server/config';

const execFileAsync = promisify(execFile);

function arg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const sourceObjectKey = arg('--source');
const collectionCode = arg('--collection');
const creatorDisplay = arg('--creator');
const workTitle = arg('--work');
const ownerId = arg('--owner') ?? '30iyovrlwm2q';
const discogsIdOverride = arg('--discogs-id');
const dryRun = process.argv.includes('--dry-run');

if (!sourceObjectKey || !collectionCode || !creatorDisplay || !workTitle) {
  console.error('Usage: migrate-ref-album.ts --source <ref/...> --collection <code> --creator <name> --work <title> [--discogs-id <id>] [--dry-run]');
  process.exit(1);
}

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const FRONT_PRIORITY = /(cover|front|^fr\b|copertina.*front|folder|albumart)/i;

async function findSourceFolderCover(sourceKey: string): Promise<string | null> {
  try {
    const files = await listWasabiSupplementalFiles(sourceKey, 0);
    const images = files
      .map((o) => o.objectKey)
      .filter((k) => k && IMAGE_EXTS.has(extname(k).toLowerCase()));
    if (!images.length) return null;
    const front = images.find((k) => FRONT_PRIORITY.test(basename(k)));
    return front ?? images[0]!;
  } catch {
    return null;
  }
}

async function searchItunesCover(creator: string, albumTitle: string): Promise<string | null> {
  const term = `${creator} ${albumTitle}`.replace(/\s+/g, ' ').trim();
  if (term.length < 4) return null;
  try {
    const url = new URL('https://itunes.apple.com/search');
    url.searchParams.set('term', term);
    url.searchParams.set('entity', 'album');
    url.searchParams.set('limit', '5');
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: Array<{ artistName?: string; collectionName?: string; artworkUrl100?: string }> };
    const norm = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const cTokens = norm(creator).split(/\W+/).filter((t) => t.length >= 3);
    const aTokens = norm(albumTitle).split(/\W+/).filter((t) => t.length >= 3);
    const match = (data.results ?? []).find((r) => {
      const hay = `${norm(r.artistName ?? '')} ${norm(r.collectionName ?? '')}`;
      const cHit = !cTokens.length || cTokens.some((t) => hay.includes(t));
      const aHit = aTokens.slice(0, 2).some((t) => hay.includes(t));
      return cHit && aHit && Boolean(r.artworkUrl100);
    });
    if (!match?.artworkUrl100) return null;
    return match.artworkUrl100.replace(/100x100bb/i, '600x600bb');
  } catch {
    return null;
  }
}

async function extractEmbeddedCover(sourceKey: string, canonicalDir: string): Promise<{ artifactObjectKey: string; contentType: string } | null> {
  const dir = await mkdtemp(join(tmpdir(), 'aby-cover-extract-'));
  try {
    const audioPath = join(dir, `track${extname(sourceKey).toLowerCase()}`);
    const outPath = join(dir, 'cover.jpg');
    await downloadWasabiSourceObject(sourceKey, audioPath);
    const config = readConfig();
    await execFileAsync(config.FFMPEG_PATH, ['-y', '-v', 'error', '-i', audioPath, '-an', '-vcodec', 'mjpeg', '-frames:v', '1', outPath], { timeout: 15_000 });
    const st = await stat(outPath).catch(() => null);
    if (!st || st.size < 1000) return null;
    const artifactObjectKey = `${canonicalDir}/cover.jpg`;
    await uploadWasabiArtifact(artifactObjectKey, outPath, 'image/jpeg');
    return { artifactObjectKey, contentType: 'image/jpeg' };
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const repo = getRepository();

// Extract folder context from sourceObjectKey (ref/<col>/<artistFolder>/<albumFolder>/<file>)
const sourceSegments = sourceObjectKey.split('/').filter(Boolean);
const folderAlbumName = sourceSegments.length >= 2 ? sourceSegments[sourceSegments.length - 2]! : '';
const folderArtistName = sourceSegments.length >= 3 ? sourceSegments[sourceSegments.length - 3]! : '';

const GENERIC_ALBUM_RE = /^(?:(?:19|20)\d{2}|vol(?:umen?)?\.?\s*\d+|cd\s*\d+|disc\s*\d+|covers?|a[l\u0301]lbum desconocido|unknown album|sin t[ií]tulo|untitled|varios|misc)$/i;

function normTokens(value: string): string[] {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length >= 4 && !/^(?:19|20)\d{2}$/.test(tok) && !['various', 'artists', 'album', 'volume', 'music', 'musica', 'collection', 'edition', 'complete', 'works', 'unknown'].includes(tok));
}

function isSaneDiscogsMatch(
  candidate: { title?: string; creator?: string; tracklist?: Array<{ type?: string }> },
  expectedCreator: string,
  expectedAlbum: string,
  localTrackCount: number
): boolean {
  const candText = normTokens(`${candidate.creator ?? ''} ${candidate.title ?? ''}`);
  const candSet = new Set(candText);
  const creatorTokens = normTokens(expectedCreator);
  const albumTokens = normTokens(expectedAlbum);

  // If we know a non-generic creator/folder artist, require at least one meaningful artist token overlap
  if (creatorTokens.length > 0) {
    const artistOverlap = creatorTokens.some((tok) => candSet.has(tok));
    if (!artistOverlap) return false;
  }

  // If the album title is NOT generic, require at least one meaningful album token overlap (or exact track count match)
  if (albumTokens.length > 0 && !GENERIC_ALBUM_RE.test(expectedAlbum.trim())) {
    const albumOverlap = albumTokens.some((tok) => candSet.has(tok));
    const discogsTracks = (candidate.tracklist ?? []).filter((t) => t.type !== 'heading').length;
    const exactTrackMatch = localTrackCount >= 3 && discogsTracks === localTrackCount;
    if (!albumOverlap && !exactTrackMatch) return false;
  }

  return true;
}

// 1. Inspect source in Wasabi
let preview = await inspectWasabiSource(ownerId, {
  mediaKind: 'aud',
  sourceObjectKey,
  collectionCode,
  creatorDisplay,
  workTitle,
  analyze: false
}, repo);

// Build folder-aware search query (never search Discogs with bare "2009", "Vol 01", "Covers" without folder artist!)
const effectiveCreator = (
  creatorDisplay && !/^various(\s+artists)?$/i.test(creatorDisplay) ? creatorDisplay
  : folderArtistName && folderArtistName !== collectionCode ? folderArtistName
  : preview.candidateMetadata.albumArtist || preview.candidateMetadata.creator || ''
).trim();

const rawAlbumTitle = (workTitle || folderAlbumName || preview.candidateMetadata.albumTitle || '').trim();
const effectiveAlbumTitle = GENERIC_ALBUM_RE.test(rawAlbumTitle) && effectiveCreator
  ? `${effectiveCreator} ${rawAlbumTitle}`.trim()
  : rawAlbumTitle;

// 2. Automatically enrich with Discogs (cover + credits/performers + recording/mics/technique notes)
let discogsCandidate = null;
const isGenericCompilation = /^various(\s+artists)?$/i.test(effectiveCreator) && (/\bcd\s*\d+/i.test(rawAlbumTitle) || /\bvol\.?\s*\d+/i.test(rawAlbumTitle));
try {
  if (discogsIdOverride) {
    discogsCandidate = await getDiscogsRelease(discogsIdOverride);
  } else if (!isGenericCompilation) {
    const candidate = await searchDiscogsRelease({
      creator: effectiveCreator,
      albumTitle: effectiveAlbumTitle,
      year: preview.candidateMetadata.releaseDate
    });
    const localCount = preview.candidateMetadata.tracks?.length ?? 1;
    if (candidate && isSaneDiscogsMatch(candidate, effectiveCreator, rawAlbumTitle, localCount)) {
      discogsCandidate = candidate;
    } else if (candidate) {
      console.warn(`[Discogs] Rejected mismatched release "${candidate.creator} — ${candidate.title}" for folder "${folderArtistName}/${folderAlbumName}"`);
    }
  }
  if (discogsCandidate) {
    if (discogsCandidate.coverUrl && /spacer\.gif/i.test(discogsCandidate.coverUrl)) {
      delete discogsCandidate.coverUrl;
    }
    // Preserve authentic embedded track titles unless they are generic placeholders
    const prevTracks = preview.candidateMetadata.tracks?.map((t) => ({ ...t }));
    const genericTrackRe = /^(?:pista|piste ?audio|track|untitled|sin t[ií]tulo|audio ?track)?[ _-]*\d{1,3}$/i;
    const hadRealEmbeddedTitles = Boolean(
      prevTracks?.length && prevTracks.filter((t) => t.recordingTitle && !genericTrackRe.test(t.recordingTitle.trim())).length >= Math.ceil(prevTracks.length * 0.6)
    );
    preview = applyDiscogsToIngestPreview(preview, discogsCandidate);
    if (hadRealEmbeddedTitles && prevTracks && preview.candidateMetadata.tracks) {
      const discogsTrackCount = (discogsCandidate.tracklist ?? []).filter((t) => t.type !== 'heading').length;
      if (discogsTrackCount !== prevTracks.length) {
        preview.candidateMetadata.tracks = preview.candidateMetadata.tracks.map((t, idx) => ({
          ...t,
          recordingTitle: prevTracks[idx]?.recordingTitle || t.recordingTitle
        }));
      }
    }
    await repo.updatePreviewMetadata(ownerId, preview.id, preview.candidateMetadata);
  }
} catch (error) {
  console.warn('[Discogs] Enrichment skipped:', error instanceof Error ? error.message : String(error));
}

// 3. Cover Art Waterfall if Discogs / CAA didn't yield a cover
const canonicalDir = dirname(preview.candidateMetadata.canonicalObjectKey || `aby/aud/${collectionCode}/unknown/album/track.mp3`);
if (!preview.candidateMetadata.imageCandidates?.length) {
  // Tier 2: Source folder scan in ref/
  const folderCover = await findSourceFolderCover(sourceObjectKey);
  if (folderCover && !dryRun) {
    const ext = extname(folderCover).toLowerCase() || '.jpg';
    const contentType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const artifactObjectKey = `${canonicalDir}/cover${ext}`;
    await copyWasabiSupplementalObject(folderCover, artifactObjectKey, true);
    preview.candidateMetadata.imageCandidates = [{
      authority: 'manual-upload',
      url: `https://aby.zztt.org/${artifactObjectKey}`,
      kind: 'cover',
      exactRelease: true,
      sourceId: artifactObjectKey,
      provenance: { artifactObjectKey, contentType, sourceObjectKey: folderCover }
    }];
    await repo.updatePreviewMetadata(ownerId, preview.id, preview.candidateMetadata);
  }
}

if (!preview.candidateMetadata.imageCandidates?.length) {
  // Tier 3: Apple Music / iTunes Search API
  const itunesUrl = await searchItunesCover(
    creatorDisplay || preview.candidateMetadata.creator || '',
    preview.candidateMetadata.albumTitle || workTitle
  );
  if (itunesUrl) {
    preview.candidateMetadata.imageCandidates = [{
      authority: 'itunes',
      url: itunesUrl,
      kind: 'cover',
      exactRelease: false,
      sourceId: itunesUrl,
      provenance: { provider: 'itunes' }
    }];
    await repo.updatePreviewMetadata(ownerId, preview.id, preview.candidateMetadata);
  }
}

if (!preview.candidateMetadata.imageCandidates?.length && !dryRun) {
  // Tier 4: Embedded ID3/MP4 artwork
  const embedded = await extractEmbeddedCover(sourceObjectKey, canonicalDir);
  if (embedded) {
    preview.candidateMetadata.imageCandidates = [{
      authority: 'manual-upload',
      url: `https://aby.zztt.org/${embedded.artifactObjectKey}`,
      kind: 'cover',
      exactRelease: true,
      sourceId: embedded.artifactObjectKey,
      provenance: embedded
    }];
    await repo.updatePreviewMetadata(ownerId, preview.id, preview.candidateMetadata);
  }
}

if (dryRun) {
  console.log(JSON.stringify({
    dryRun: true,
    previewId: preview.id,
    albumTitle: preview.candidateMetadata.albumTitle,
    creator: preview.candidateMetadata.creator,
    coverUrl: preview.candidateMetadata.imageCandidates?.[0]?.url ?? null,
    coverAuthority: preview.candidateMetadata.imageCandidates?.[0]?.authority ?? null,
    discogsUrl: discogsCandidate?.canonicalUrl ?? null,
    creditsCount: preview.candidateMetadata.roles?.length ?? 0,
    hasNotes: Boolean(preview.candidateMetadata.albumNotes),
    tracks: preview.candidateMetadata.tracks?.length ?? 1
  }, null, 2));
  process.exit(0);
}

// 4. Promote to canonical Wasabi path & verify SHA-256
const promoted = await promoteIngestCandidate(ownerId, preview.id, repo);

// 5. Commit to Aby PostgreSQL
const meta = promoted.preview.candidateMetadata;
const asset = await repo.commitPreview(
  ownerId,
  preview.id,
  workTitle,
  meta.recordingTitle,
  meta.albumTitle,
  meta.creator,
  meta.date,
  meta.releaseDate,
  meta.label,
  meta.catalogNumber,
  meta.tracks
);

console.log(JSON.stringify({
  committed: true,
  assetId: asset.id,
  workId: asset.workId,
  albumId: asset.albumId,
  objectKey: asset.objectKey,
  tracksPromoted: meta.tracks?.length ?? 1,
  coverUrl: meta.imageCandidates?.[0]?.url ?? null,
  coverAuthority: meta.imageCandidates?.[0]?.authority ?? null,
  discogsUrl: discogsCandidate?.canonicalUrl ?? null,
  creditsCount: meta.roles?.length ?? 0,
  sourceRetirement: promoted.sourceRetirement
}, null, 2));
process.exit(0);
