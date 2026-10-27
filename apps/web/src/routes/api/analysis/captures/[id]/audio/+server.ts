import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { api, ownerFor } from '$lib/server/errors';
import { captureAudioFile } from '$lib/server/analysis-captures';
import type { RequestHandler } from './$types';

/** Byte-range playback so the browser can seek inside a capture. */
export const GET: RequestHandler = (event) => api('analysis.capture.audio', async () => {
  const file = await captureAudioFile(ownerFor(event), event.params.id);
  const headers = new Headers({ 'content-type': file.contentType, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=300' });
  const range = /^bytes=(\d*)-(\d*)$/.exec(event.request.headers.get('range') ?? '');
  if (!range || (!range[1] && !range[2])) {
    headers.set('content-length', String(file.sizeBytes));
    return new Response(Readable.toWeb(createReadStream(file.path)) as unknown as ReadableStream, { status: 200, headers });
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, file.sizeBytes - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), file.sizeBytes - 1) : file.sizeBytes - 1;
  if (start > end || start >= file.sizeBytes) {
    headers.set('content-range', `bytes */${file.sizeBytes}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('content-range', `bytes ${start}-${end}/${file.sizeBytes}`);
  headers.set('content-length', String(end - start + 1));
  return new Response(Readable.toWeb(createReadStream(file.path, { start, end })) as unknown as ReadableStream, { status: 206, headers });
});
