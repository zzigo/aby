import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { readConfig } from '$lib/server/config';
import { assertAbyObjectKey } from '$lib/server/storage';
import type { RequestHandler } from './$types';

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

export const HEAD: RequestHandler = async ({ url }) => {
  const check = verifyStreamParams(url);
  if (check instanceof Response) return check;
  const config = readConfig();
  const head = await getS3().send(new HeadObjectCommand({
    Bucket: config.WASABI_BUCKET!,
    Key: toFullKey(check.mp4Key),
  }));
  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  });
  if (head.ContentLength != null) headers.set('Content-Length', String(head.ContentLength));
  if (head.ETag) headers.set('ETag', head.ETag);
  return new Response(null, { status: 200, headers });
};

export const GET: RequestHandler = async ({ url, request }) => {
  const check = verifyStreamParams(url);
  if (check instanceof Response) return check;
  const config = readConfig();
  const range = request.headers.get('range') ?? undefined;

  const obj = await getS3().send(new GetObjectCommand({
    Bucket: config.WASABI_BUCKET!,
    Key: toFullKey(check.mp4Key),
    ...(range ? { Range: range } : {}),
  }));

  if (!obj.Body) {
    return new Response('Empty stream', { status: 502 });
  }

  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  });
  if (obj.ContentLength != null) headers.set('Content-Length', String(obj.ContentLength));
  if (obj.ContentRange) headers.set('Content-Range', obj.ContentRange);
  if (obj.ETag) headers.set('ETag', obj.ETag);

  const webStream = typeof (obj.Body as any).transformToWebStream === 'function'
    ? (obj.Body as any).transformToWebStream()
    : Readable.toWeb(obj.Body as Readable);

  return new Response(webStream as ReadableStream, {
    status: range && obj.ContentRange ? 206 : 200,
    headers,
  });
};
