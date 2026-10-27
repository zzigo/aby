import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { RequestEvent } from '@sveltejs/kit';
import { isAudioAnalysisDocument, summarizeDocument, type AnalysisCapture, type AudioAnalysisDocument } from '../analysis/types';
import { runAnalyzer } from './audio-analysis';
import { readConfig } from './config';
import { AbyError, ownerFor } from './errors';
import { log } from './logger';

/**
 * Ephemeral captures: recordings of streamed audio (Spotify, YouTube, any app routed
 * through BlackHole) analysed with the same pipeline as library assets. They live on the
 * server's local disk under a TTL, never in Wasabi and never in the catalogue.
 */

type StoredCapture = AnalysisCapture & { ownerId: string; fileName: string };

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTENSIONS: Record<string, string> = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/x-m4a': 'm4a', 'audio/aiff': 'aiff', 'audio/x-aiff': 'aiff'
};

export function captureRoot(): string {
  return readConfig().ABY_ANALYSIS_CAPTURE_DIR ?? join(tmpdir(), 'aby-analysis-captures');
}

function captureDirectory(id: string): string {
  if (!ID_PATTERN.test(id)) throw new AbyError('capture_not_found', 'Capture not found', 404);
  return join(captureRoot(), id);
}

function publicCapture(stored: StoredCapture): AnalysisCapture {
  const capture: Partial<StoredCapture> = { ...stored };
  delete capture.ownerId;
  delete capture.fileName;
  return capture as AnalysisCapture;
}

async function readMeta(id: string): Promise<StoredCapture | null> {
  try {
    return JSON.parse(await readFile(join(captureDirectory(id), 'meta.json'), 'utf8')) as StoredCapture;
  } catch {
    return null;
  }
}

async function writeMeta(meta: StoredCapture): Promise<void> {
  const directory = captureDirectory(meta.id);
  await writeFile(join(directory, 'meta.json.partial'), JSON.stringify(meta));
  await rename(join(directory, 'meta.json.partial'), join(directory, 'meta.json'));
}

/** The CLI capture skill authenticates with a static bearer token mapped to one owner. */
export function captureOwnerFor(event: RequestEvent): string {
  const config = readConfig();
  const header = event.request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token && config.ABY_CAPTURE_TOKEN && config.ABY_CAPTURE_OWNER_ID) {
    const expected = Buffer.from(config.ABY_CAPTURE_TOKEN);
    const received = Buffer.from(token);
    if (expected.length === received.length && timingSafeEqual(expected, received)) return config.ABY_CAPTURE_OWNER_ID;
    throw new AbyError('capture_token_invalid', 'Capture token is not valid', 401);
  }
  return ownerFor(event);
}

export async function pruneExpiredCaptures(now = Date.now()): Promise<number> {
  let removed = 0;
  const entries = await readdir(captureRoot()).catch(() => [] as string[]);
  for (const id of entries) {
    if (!ID_PATTERN.test(id)) continue;
    const meta = await readMeta(id);
    const orphanAge = meta ? 0 : now - ((await stat(join(captureRoot(), id)).catch(() => null))?.mtimeMs ?? 0);
    const expired = meta ? Date.parse(meta.expiresAt) <= now : orphanAge > 86_400_000;
    if (expired) {
      await rm(join(captureRoot(), id), { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}

export async function listCaptures(ownerId: string): Promise<AnalysisCapture[]> {
  await pruneExpiredCaptures();
  const entries = await readdir(captureRoot()).catch(() => [] as string[]);
  const metas = await Promise.all(entries.filter((id) => ID_PATTERN.test(id)).map(readMeta));
  return metas.filter((meta): meta is StoredCapture => meta?.ownerId === ownerId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map(publicCapture);
}

export async function getCapture(ownerId: string, id: string): Promise<{ capture: AnalysisCapture; analysis: AudioAnalysisDocument | null }> {
  const meta = await readMeta(id);
  if (!meta || meta.ownerId !== ownerId || Date.parse(meta.expiresAt) <= Date.now()) throw new AbyError('capture_not_found', 'Capture not found', 404);
  let analysis: AudioAnalysisDocument | null = null;
  if (meta.status === 'ready') {
    const parsed: unknown = JSON.parse(await readFile(join(captureDirectory(id), 'analysis.json'), 'utf8'));
    analysis = isAudioAnalysisDocument(parsed) ? parsed : null;
  }
  return { capture: publicCapture(meta), analysis };
}

export async function captureAudioFile(ownerId: string, id: string): Promise<{ path: string; contentType: string; sizeBytes: number }> {
  const meta = await readMeta(id);
  if (!meta || meta.ownerId !== ownerId) throw new AbyError('capture_not_found', 'Capture not found', 404);
  const path = join(captureDirectory(id), meta.fileName);
  return { path, contentType: meta.contentType, sizeBytes: (await stat(path)).size };
}

export async function deleteCapture(ownerId: string, id: string): Promise<void> {
  const meta = await readMeta(id);
  if (!meta || meta.ownerId !== ownerId) throw new AbyError('capture_not_found', 'Capture not found', 404);
  await rm(captureDirectory(id), { recursive: true, force: true });
}

function byteLimit(limit: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length;
      if (total > limit) callback(new AbyError('capture_too_large', `Capture exceeds ${Math.round(limit / 1_048_576)} MB`, 413));
      else callback(null, chunk);
    }
  });
}

async function analyzeCapture(meta: StoredCapture): Promise<void> {
  const directory = captureDirectory(meta.id);
  try {
    const document = await runAnalyzer(join(directory, meta.fileName), join(directory, 'analysis.json'));
    await writeMeta({ ...meta, status: 'ready', durationS: document.source.durationS, summary: summarizeDocument(document) });
  } catch (error) {
    log('warn', 'analysis.capture_failed', { captureId: meta.id, error });
    const current = await readMeta(meta.id);
    if (current) await writeMeta({ ...current, status: 'failed', error: error instanceof Error ? error.message : String(error) });
  }
}

export async function createCapture(ownerId: string, input: {
  label: string;
  source: AnalysisCapture['source'];
  contentType: string;
  body: ReadableStream<Uint8Array> | null;
}): Promise<AnalysisCapture> {
  if (!input.body) throw new AbyError('capture_empty', 'Capture body is empty', 400);
  const config = readConfig();
  await pruneExpiredCaptures();
  const id = randomUUID();
  const directory = captureDirectory(id);
  await mkdir(directory, { recursive: true });
  const contentType = input.contentType.split(';')[0]!.trim().toLowerCase();
  const fileName = `audio.${EXTENSIONS[contentType] ?? 'bin'}`;
  try {
    await pipeline(
      Readable.fromWeb(input.body as unknown as WebReadableStream<Uint8Array>),
      byteLimit(config.ABY_ANALYSIS_CAPTURE_MAX_BYTES),
      createWriteStream(join(directory, fileName), { flags: 'wx' })
    );
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  const sizeBytes = (await stat(join(directory, fileName))).size;
  if (sizeBytes < 1024) {
    await rm(directory, { recursive: true, force: true });
    throw new AbyError('capture_empty', 'Capture contains no audio', 400);
  }
  const createdAt = new Date();
  const meta: StoredCapture = {
    id, ownerId, fileName, contentType: contentType || 'application/octet-stream', sizeBytes,
    label: input.label.trim().slice(0, 200) || `Capture ${createdAt.toISOString().slice(0, 16).replace('T', ' ')}`,
    source: input.source,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + config.ABY_ANALYSIS_CAPTURE_TTL_HOURS * 3_600_000).toISOString(),
    status: 'analyzing'
  };
  await writeMeta(meta);
  void analyzeCapture(meta);
  return publicCapture(meta);
}
