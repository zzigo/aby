import type { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { readConfig } from '$lib/server/config';
import { api } from '$lib/server/errors';
import { verifyMovieStreamUrl } from '$lib/server/movie-stream';
import { parseByteRange, resilientRangeStream } from '$lib/server/resilient-range';
import { toWasabiKey, wasabiClient } from '$lib/server/storage';
import type { RequestHandler } from './$types';

interface ObjectMeta { size: number; etag?: string; ts: number }

const META_TTL_MS = 5 * 60_000;
const metaCache = new Map<string, ObjectMeta>();

function locate(url: URL): { Bucket: string; Key: string } {
  const config = readConfig();
  return { Bucket: config.WASABI_BUCKET!, Key: toWasabiKey(verifyMovieStreamUrl(url), config.wasabiRootPrefix) };
}

async function objectMeta(target: { Bucket: string; Key: string }): Promise<ObjectMeta> {
  const cached = metaCache.get(target.Key);
  if (cached && Date.now() - cached.ts < META_TTL_MS) return cached;
  const head = await wasabiClient().send(new HeadObjectCommand(target), { abortSignal: AbortSignal.timeout(8000) });
  const meta = { size: Number(head.ContentLength ?? 0), etag: head.ETag, ts: Date.now() };
  metaCache.set(target.Key, meta);
  return meta;
}

function baseHeaders(meta: ObjectMeta): Headers {
  const headers = new Headers({
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
  });
  if (meta.etag) headers.set('etag', meta.etag);
  return headers;
}

export const HEAD: RequestHandler = ({ url }) =>
  api('av.movies.stream.head', async () => {
    const meta = await objectMeta(locate(url));
    const headers = baseHeaders(meta);
    headers.set('content-length', String(meta.size));
    return new Response(null, { status: 200, headers });
  });

export const GET: RequestHandler = ({ url, request }) =>
  api('av.movies.stream', async () => {
    const target = locate(url);
    const meta = await objectMeta(target);
    const headers = baseHeaders(meta);
    const range = parseByteRange(request.headers.get('range'), meta.size);
    if (range === 'unsatisfiable') {
      headers.set('content-range', `bytes */${meta.size}`);
      return new Response(null, { status: 416, headers });
    }

    // AVPlayer requires the exact range it asked for; never shorten this response.
    const { start, end } = range ?? { start: 0, end: meta.size - 1 };
    headers.set('content-length', String(end - start + 1));
    if (range) headers.set('content-range', `bytes ${start}-${end}/${meta.size}`);

    const body = resilientRangeStream({
      start,
      end,
      open: async (from, to, signal) => {
        const object = await wasabiClient().send(
          new GetObjectCommand({ ...target, Range: `bytes=${from}-${to}`, IfMatch: meta.etag }),
          { abortSignal: signal },
        );
        const stream = object.Body as Readable;
        // Destroying a socket on purpose must not surface as an unhandled stream error.
        stream.on('error', () => {});
        return { body: stream, close: () => { stream.destroy(); } };
      },
    });
    return new Response(body, { status: range ? 206 : 200, headers });
  });
