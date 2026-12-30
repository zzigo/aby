import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { readConfig } from '$lib/server/config';
import { assertAbyObjectKey } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB max per open-ended range response for iOS AVPlayer stability
const sizeCache = new Map<string, { size: number; etag?: string; ts: number }>();

let s3Client: S3Client | null = null;

function getS3(): S3Client {
  if (s3Client) return s3Client;
  const config = readConfig();
  s3Client = new S3Client({
    region: config.WASABI_REGION || 'eu-central-2',
    endpoint: config.WASABI_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.WASABI_ACCESS_KEY_ID!,
      secretAccessKey: config.WASABI_SECRET_ACCESS_KEY!,
    },
  });
  return s3Client;
}

function hmacSecret(): string {
  const config = readConfig();
  return config.WASABI_SECRET_ACCESS_KEY || 'aby-stream-fallback-secret';
}

export function _signMovieStreamUrl(mp4Key: string, ttlSec = 6 * 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = createHmac('sha256', hmacSecret())
    .update(`${mp4Key}:${exp}`)
    .digest('hex')
    .slice(0, 32);
  return `/api/av/movies/stream?key=${encodeURIComponent(mp4Key)}&exp=${exp}&sig=${sig}`;
}

function verifyStreamParams(url: URL): { mp4Key: string } | Response {
  const rawKey = url.searchParams.get('key') ?? '';
  const exp = Number(url.searchParams.get('exp') ?? '0');
  const sig = url.searchParams.get('sig') ?? '';
  if (!rawKey || !Number.isFinite(exp) || !sig) {
    return new Response('Missing stream signature', { status: 403 });
  }
  if (exp < Math.floor(Date.now() / 1000)) {
    return new Response('Stream link expired', { status: 403 });
  }
  let mp4Key: string;
  try {
    mp4Key = assertAbyObjectKey(rawKey, 'aby/mov/');
  } catch {
    return new Response('Invalid key', { status: 400 });
  }
  const expected = createHmac('sha256', hmacSecret())
    .update(`${mp4Key}:${exp}`)
    .digest('hex')
    .slice(0, 32);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return new Response('Invalid stream signature', { status: 403 });
  }
  return { mp4Key };
}

function toFullKey(mp4Key: string): string {
  const config = readConfig();
  const root = (config.wasabiRootPrefix || '').replace(/^\/+|\/+$/g, '');
  const clean = mp4Key.replace(/^\/+/, '');
  return root ? `${root}/${clean}` : clean;
}

async function getObjectMeta(bucket: string, fullKey: string): Promise<{ size: number; etag?: string }> {
  const cached = sizeCache.get(fullKey);
  if (cached && Date.now() - cached.ts < 30 * 60_000) return cached;
  const head = await getS3().send(new HeadObjectCommand({ Bucket: bucket, Key: fullKey }));
  const meta = { size: Number(head.ContentLength ?? 0), etag: head.ETag, ts: Date.now() };
  if (meta.size > 0) sizeCache.set(fullKey, meta);
  return meta;
}

function parseRange(header: string | null, total: number): { start: number; end: number } | null {
  if (!header || !header.startsWith('bytes=')) return null;
  const spec = header.slice(6).split(',')[0].trim();
  const [sStr, eStr] = spec.split('-');
  if (sStr === '' && eStr) {
    const suffix = Number(eStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(sStr);
  if (!Number.isFinite(start) || start < 0 || start >= total) return null;
  const requestedEnd = eStr ? Number(eStr) : start + CHUNK_BYTES - 1;
  const cappedEnd = Math.min(
    Number.isFinite(requestedEnd) ? requestedEnd : start + CHUNK_BYTES - 1,
    start + CHUNK_BYTES - 1,
    total - 1,
  );
  if (cappedEnd < start) return null;
  return { start, end: cappedEnd };
}

export const HEAD: RequestHandler = async ({ url }) => {
  const check = verifyStreamParams(url);
  if (check instanceof Response) return check;
  const config = readConfig();
  const meta = await getObjectMeta(config.WASABI_BUCKET!, toFullKey(check.mp4Key));
  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(meta.size),
    'Cache-Control': 'private, max-age=3600',
  });
  if (meta.etag) headers.set('ETag', meta.etag);
  return new Response(null, { status: 200, headers });
};

export const GET: RequestHandler = async ({ url, request }) => {
  const check = verifyStreamParams(url);
  if (check instanceof Response) return check;
  const config = readConfig();
  const bucket = config.WASABI_BUCKET!;
  const fullKey = toFullKey(check.mp4Key);
  const meta = await getObjectMeta(bucket, fullKey);
  if (meta.size <= 0) return new Response('Empty file', { status: 404 });

  const rangeHeader = request.headers.get('range');
  const parsed = parseRange(rangeHeader, meta.size);
  if (rangeHeader && !parsed) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${meta.size}` },
    });
  }

  const start = parsed ? parsed.start : 0;
  const end = parsed ? parsed.end : Math.min(CHUNK_BYTES - 1, meta.size - 1);
  const contentLength = end - start + 1;

  const obj = await getS3().send(new GetObjectCommand({
    Bucket: bucket,
    Key: fullKey,
    Range: `bytes=${start}-${end}`,
  }));

  if (!obj.Body) return new Response('Empty stream', { status: 502 });

  const nodeStream = obj.Body as Readable;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on('data', (chunk: Buffer) => {
        try { controller.enqueue(new Uint8Array(chunk)); } catch { nodeStream.destroy(); }
      });
      nodeStream.on('end', () => {
        try { controller.close(); } catch { /* already closed */ }
      });
      nodeStream.on('error', () => {
        try { controller.close(); } catch { /* ignore */ }
      });
    },
    cancel() {
      nodeStream.destroy();
    },
  });

  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(contentLength),
    'Content-Range': `bytes ${start}-${end}/${meta.size}`,
    'Cache-Control': 'private, max-age=3600',
  });
  if (meta.etag) headers.set('ETag', meta.etag);

  return new Response(body, { status: 206, headers });
};
