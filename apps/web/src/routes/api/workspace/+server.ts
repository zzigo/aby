import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { AbyError, api, jsonBody, ownerFor } from '$lib/server/errors';
import { getAvRepository } from '$lib/server/av-repository';
import { getRepository } from '$lib/server/repository';
import { artifactUrl, listWasabiObjectsUnderPrefix } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const execFileAsync = promisify(execFile);
const MOVIE_PROBE_CACHE_FILE = '/tmp/aby-workspace-movie-probe.json';

interface MovieProbeCacheEntry {
  sizeBytes: number;
  durationMs: number;
  audioLangs: string[];
}

let probeCacheMem: Record<string, MovieProbeCacheEntry> | null = null;

async function loadProbeCache(): Promise<Record<string, MovieProbeCacheEntry>> {
  if (probeCacheMem) return probeCacheMem;
  try {
    const raw = await fs.readFile(MOVIE_PROBE_CACHE_FILE, 'utf8');
    probeCacheMem = JSON.parse(raw);
    return probeCacheMem!;
  } catch {
    probeCacheMem = {};
    return probeCacheMem;
  }
}

async function saveProbeCache(cache: Record<string, MovieProbeCacheEntry>) {
  probeCacheMem = cache;
  try {
    await fs.writeFile(MOVIE_PROBE_CACHE_FILE, JSON.stringify(cache), 'utf8');
  } catch {
    /* ignore */
  }
}

async function probeMovieMeta(mp4Key: string, sizeBytes: number, cache: Record<string, MovieProbeCacheEntry>): Promise<MovieProbeCacheEntry> {
  const existing = cache[mp4Key];
  if (existing && existing.sizeBytes === sizeBytes) return existing;

  try {
    const { url } = await artifactUrl(mp4Key, 'video/mp4');
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type:stream_tags=language',
        '-of', 'json',
        url,
      ],
      { timeout: 9000 },
    );
    const parsed = JSON.parse(stdout);
    const durationMs = Math.round(Number(parsed?.format?.duration || 0) * 1000);
    const audioLangs: string[] = [];
    for (const s of parsed?.streams ?? []) {
      if (s.codec_type !== 'audio') continue;
      const lang = String(s.tags?.language || 'und').toUpperCase();
      if (!audioLangs.includes(lang)) audioLangs.push(lang);
    }
    const entry: MovieProbeCacheEntry = { sizeBytes, durationMs, audioLangs };
    cache[mp4Key] = entry;
    return entry;
  } catch {
    return { sizeBytes, durationMs: 0, audioLangs: [] };
  }
}

const DIRECTOR_NAMES: Record<string, string> = {
  tourneur: 'Jacques Tourneur',
  skolimowski: 'Jerzy Skolimowski',
  baumbach: 'Noah Baumbach',
  daniels: 'Daniels',
  sanders: 'Rupert Sanders',
  franju: 'Georges Franju',
  cronenberg: 'David Cronenberg',
  korine: 'Harmony Korine',
  campion: 'Jane Campion',
  cassavetes: 'John Cassavetes',
  gilliam: 'Terry Gilliam',
  harvey: 'Herk Harvey',
  corbiau: 'Gérard Corbiau',
  tati: 'Jacques Tati',
};

const SUB_LANG_ORDER: Record<string, number> = {
  ENG: 0, EN: 0,
  SPA: 1, ES: 1,
  NOR: 2, NOB: 2, NNO: 2, NO: 2,
  ITA: 3, IT: 3,
  DEU: 4, GER: 4, DE: 4,
  FRA: 5, FRE: 5, FR: 5,
  RUS: 6, RU: 6,
};

function formatDirector(slug: string): string {
  const low = slug.trim().toLowerCase();
  if (DIRECTOR_NAMES[low]) return DIRECTOR_NAMES[low];
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseSubtitleCode(filename: string): string {
  const parts = filename.replace(/\.vtt$/i, '').split('.');
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    const p = parts[i].toLowerCase();
    if (/^\d+$/.test(p)) continue;
    if (/^[a-z]{2,3}$/.test(p)) return p.toUpperCase();
  }
  return 'UND';
}

async function listCanonicalMovieRows() {
  const objects = await listWasabiObjectsUnderPrefix('aby/mov').catch(() => []);
  const byDir = new Map<string, Array<{ key: string; sizeBytes: number }>>();
  for (const obj of objects) {
    if (obj.key.includes('/.aby-proxies/') || obj.key.endsWith('.DS_Store')) continue;
    const slash = obj.key.lastIndexOf('/');
    const dir = slash >= 0 ? obj.key.slice(0, slash) : 'aby/mov';
    const list = byDir.get(dir) ?? [];
    list.push(obj);
    byDir.set(dir, list);
  }

  const cache = await loadProbeCache();
  let cacheDirty = false;
  const movieEntries: Array<{
    mp4Key: string;
    sizeBytes: number;
    title: string;
    year: string;
    director: string;
    subtitles: string[];
  }> = [];

  for (const [dir, files] of byDir.entries()) {
    const mp4s = files.filter((f) => f.key.toLowerCase().endsWith('.mp4'));
    if (!mp4s.length) continue;
    const relParts = dir.replace(/^aby\/mov\/?/, '').split('/').filter(Boolean);
    const directorSlug = relParts.length >= 2 ? relParts[0] : '';
    const folderName = relParts[relParts.length - 1] ?? '';
    const subs = [...new Set(
      files
        .filter((f) => f.key.toLowerCase().endsWith('.vtt'))
        .map((f) => parseSubtitleCode(f.key.slice(f.key.lastIndexOf('/') + 1)))
    )].sort((a, b) => (SUB_LANG_ORDER[a] ?? 99) - (SUB_LANG_ORDER[b] ?? 99) || a.localeCompare(b));

    for (const mp4 of mp4s) {
      const baseName = mp4.key.slice(mp4.key.lastIndexOf('/') + 1).replace(/\.mp4$/i, '');
      const yearMatch = folderName.match(/^(\d{4})\s*-\s*(.+)$/);
      movieEntries.push({
        mp4Key: mp4.key,
        sizeBytes: mp4.sizeBytes,
        title: baseName || (yearMatch ? yearMatch[2].trim() : folderName),
        year: yearMatch ? yearMatch[1] : '',
        director: directorSlug ? formatDirector(directorSlug) : '',
        subtitles: subs,
      });
    }
  }

  const probed = await Promise.all(
    movieEntries.map(async (m) => {
      const had = Boolean(cache[m.mp4Key] && cache[m.mp4Key].sizeBytes === m.sizeBytes);
      const meta = await probeMovieMeta(m.mp4Key, m.sizeBytes, cache);
      if (!had && meta.audioLangs.length) cacheDirty = true;
      return {
        id: `movie:${m.mp4Key}`,
        type: 'movie',
        media: 'movie',
        coverUrl: '',
        hasCover: false,
        title: m.title,
        work: m.title,
        creator: m.director,
        year: m.year,
        audioLangs: meta.audioLangs,
        subtitles: m.subtitles,
        qualityTier: 'video',
        quality: 'MP4 · H.264',
        analysis: [] as string[],
        state: 'ready',
        source: m.mp4Key,
        destination: '/view',
        sizeBytes: m.sizeBytes,
        durationMs: meta.durationMs,
        tags: ['cinema'],
        externalIds: {},
        createdAt: '',
        albumGroupKey: `movie:${m.mp4Key}`,
        albumGroupLabel: m.title,
      };
    })
  );

  if (cacheDirty) void saveProbeCache(cache);
  return probed;
}

function formatAudioQuality(tech: any, objectKey: string): { qualityTier: 'lossless' | 'lossy'; quality: string } {
  const codecRaw = String(tech?.audioCodec || tech?.codec || tech?.formatName || '').toLowerCase();
  const ext = (objectKey.split('.').pop() || '').toLowerCase();
  const losslessCodecs = ['flac', 'alac', 'ape', 'wavpack', 'wv', 'pcm', 'aiff', 'wav'];
  const isLossless = losslessCodecs.some((c) => codecRaw.includes(c)) || ['flac', 'wav', 'aif', 'aiff', 'ape', 'wv'].includes(ext);
  const label = isLossless
    ? (codecRaw.includes('flac') || ext === 'flac' ? 'FLAC'
      : codecRaw.includes('alac') ? 'ALAC'
      : codecRaw.includes('ape') || ext === 'ape' ? 'APE'
      : ext === 'aif' || ext === 'aiff' ? 'AIFF'
      : 'WAV')
    : (codecRaw.includes('mp3') || ext === 'mp3' ? 'MP3'
      : codecRaw.includes('aac') || ext === 'm4a' || ext === 'aac' ? 'AAC'
      : codecRaw.includes('opus') || ext === 'opus' ? 'OPUS'
      : codecRaw.includes('vorbis') || ext === 'ogg' ? 'OGG'
      : codecRaw.includes('wma') || ext === 'wma' ? 'WMA'
      : (ext || codecRaw || 'AUDIO').toUpperCase());
  const kbps = tech?.bitRate ? Math.round(Number(tech.bitRate) / 1000) : 0;
  const khz = tech?.sampleRate ? +(Number(tech.sampleRate) / 1000).toFixed(1) : 0;
  const parts = [isLossless ? 'LOSSLESS' : 'LOSSY', label];
  if (!isLossless && kbps > 0) parts.push(`${kbps}k`);
  if (khz > 0) parts.push(`${khz}kHz`);
  return { qualityTier: isLossless ? 'lossless' : 'lossy', quality: parts.join(' · ') };
}

export const GET: RequestHandler = (event) => api('workspace.list', async () => {
  const ownerId = ownerFor(event);
  const repo = getRepository();
  const [catalog, analyzedByAsset, movieRows, captures, operations] = await Promise.all([
    repo.listCatalog(ownerId),
    repo.listAnalyzedToolsByAsset(ownerId),
    listCanonicalMovieRows(),
    getAvRepository().listCaptures(ownerId),
    getAvRepository().listOperations(ownerId),
  ]);
  const operationByItem = new Map(operations.map((operation) => [operation.avItemId, operation]));

  const rows = [
    ...movieRows,
    ...catalog.map((item) => {
      const tools = analyzedByAsset.get(item.asset.id) ?? [];
      const q = formatAudioQuality(item.asset.technicalMetadata, item.asset.objectKey);
      return {
        id: item.asset.id,
        type: 'track',
        media: item.asset.technicalMetadata.videoCodec ? 'video' : 'audio',
        coverUrl: item.coverUrl ?? '',
        hasCover: Boolean(item.coverUrl),
        title: item.recordingTitle,
        work: item.workTitle,
        creator: item.creator ?? item.albumArtist ?? '',
        year: item.releaseDate?.slice(0, 4) ?? '',
        qualityTier: q.qualityTier,
        quality: q.quality,
        audioLangs: [] as string[],
        subtitles: [] as string[],
        analysis: tools,
        state: tools.length ? 'analyzed' : 'available',
        source: item.asset.objectKey,
        destination: tools.length ? `/analysis?asset=${encodeURIComponent(item.asset.id)}` : '/player',
        sizeBytes: item.asset.technicalMetadata.sizeBytes ?? 0,
        durationMs: item.asset.technicalMetadata.durationMs,
        tags: item.asset.canonicalMetadata.tags ?? [],
        externalIds: Object.fromEntries((item.asset.canonicalMetadata.identificationCandidates ?? []).map((candidate) => [candidate.authority, candidate.externalId])),
        createdAt: item.asset.createdAt,
        albumGroupKey: item.albumId ?? `work:${item.asset.workId}`,
        albumGroupLabel: item.albumTitle ?? item.workTitle,
      };
    }),
    ...catalog.flatMap((item) => item.segments.map((segment) => ({
      id: segment.id,
      type: 'capture',
      media: 'capture',
      title: segment.label ?? `${item.recordingTitle} fragment`,
      work: item.workTitle,
      creator: item.creator ?? '',
      year: item.releaseDate?.slice(0, 4) ?? '',
      audioLangs: [] as string[],
      subtitles: [] as string[],
      analysis: ['segment'],
      state: 'accepted',
      source: item.asset.objectKey,
      destination: '/analysis',
      sizeBytes: 0,
      durationMs: segment.endTimeMs - segment.startTimeMs,
      tags: [],
      externalIds: {},
      createdAt: item.asset.createdAt,
      albumGroupKey: item.albumId ?? `work:${item.asset.workId}`,
      albumGroupLabel: item.albumTitle ?? item.workTitle,
    }))),
    ...captures.map((capture) => ({
      id: capture.id,
      type: 'capture',
      media: 'capture',
      title: capture.label ?? 'Untitled capture',
      work: '',
      creator: '',
      year: '',
      audioLangs: [] as string[],
      subtitles: [] as string[],
      analysis: ['clip'],
      state: 'shared',
      source: capture.assetId ?? capture.avItemId ?? '',
      destination: capture.shareUrl,
      sizeBytes: 0,
      durationMs: capture.endTimeMs - capture.startTimeMs,
      tags: [],
      externalIds: {},
      createdAt: capture.createdAt,
      operation: capture.avItemId ? operationByItem.get(capture.avItemId) ?? null : null,
      albumGroupKey: `capture:${capture.id}`,
      albumGroupLabel: capture.label ?? 'Untitled capture',
    })),
  ];

  return {
    rows,
    columns: [
      'media',
      'title',
      'creator',
      'year',
      'quality',
      'audioLangs',
      'subtitles',
      'analysis',
      'durationMs',
      'sizeBytes',
      'tags',
      'work',
      'state',
      'source',
    ],
  };
});

export const PATCH: RequestHandler = (event) => api('workspace.bulk-edit', async () => {
  const ownerId = ownerFor(event);
  const body = await jsonBody(event) as { ids?: unknown; field?: unknown; value?: unknown };
  if (!Array.isArray(body.ids) || !body.ids.every((id) => typeof id === 'string') || body.ids.length > 500) throw new AbyError('invalid_workspace_selection', 'Select up to 500 rows', 400);
  if (!['title', 'creator', 'tags'].includes(String(body.field)) || typeof body.value !== 'string') throw new AbyError('invalid_workspace_edit', 'Unsupported bulk field', 400);
  let updated = 0; let skipped = 0;
  for (const id of body.ids) {
    if (id.startsWith('movie:')) { skipped += 1; continue; }
    const avItem = await getAvRepository().getItem(ownerId, id);
    if (avItem) {
      if (body.field === 'title') await getAvRepository().updateItemMetadata(ownerId, id, { title: body.value.trim() });
      else if (body.field === 'creator') await getAvRepository().updateItemMetadata(ownerId, id, { director: body.value.trim() });
      else { skipped += 1; continue; }
      updated += 1; continue;
    }
    const item = await getRepository().getCatalogItem(ownerId, id);
    if (!item) { skipped += 1; continue; }
    await getRepository().updateCatalogItem(ownerId, id, {
      workTitle: item.workTitle, albumTitle: item.albumTitle ?? null,
      recordingTitle: body.field === 'title' ? body.value.trim() : item.recordingTitle,
      trackNumber: item.trackNumber ?? null,
      creator: body.field === 'creator' ? body.value.trim() : item.creator ?? null,
      releaseDate: item.releaseDate ?? null, label: item.label ?? null,
      tags: body.field === 'tags' ? body.value.split(',').map((tag) => tag.trim()).filter(Boolean) : item.asset.canonicalMetadata.tags ?? [],
    });
    updated += 1;
  }
  return { updated, skipped };
});
