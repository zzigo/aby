import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { AbyError, ownerFor } from '$lib/server/errors';
import { artifactUrl, assertAbyObjectKey } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const execFileAsync = promisify(execFile);
const CACHE_DIR = '/tmp/aby-movie-audio';

export const GET: RequestHandler = async (event) => {
  ownerFor(event);
  const rawKey = event.url.searchParams.get('key') ?? '';
  const trackParam = Number(event.url.searchParams.get('track') ?? '0');
  const mp4Key = assertAbyObjectKey(rawKey, 'aby/mov/');
  if (!mp4Key.toLowerCase().endsWith('.mp4') || !Number.isInteger(trackParam) || trackParam < 0 || trackParam > 8) {
    throw new AbyError('invalid_audio_request', 'Invalid movie audio track request', 400);
  }

  await fs.mkdir(CACHE_DIR, { recursive: true });
  const hash = createHash('sha1').update(`${mp4Key}#${trackParam}`).digest('hex');
  const outPath = path.join(CACHE_DIR, `${hash}.m4a`);

  try {
    await fs.access(outPath);
  } catch {
    const { url } = await artifactUrl(mp4Key, 'video/mp4');
    const tmpPath = `${outPath}.tmp.m4a`;
    await execFileAsync(
      'ffmpeg',
      ['-loglevel', 'error', '-y', '-i', url, '-map', `0:a:${trackParam}`, '-vn', '-sn', '-c:a', 'copy', '-movflags', '+faststart', tmpPath],
      { timeout: 60000 },
    );
    await fs.rename(tmpPath, outPath);
  }

  const stat = await fs.stat(outPath);
  const range = event.request.headers.get('range');
  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      const fh = await fs.open(outPath, 'r');
      const len = end - start + 1;
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, start);
      await fh.close();
      return new Response(buf, {
        status: 206,
        headers: {
          'content-type': 'audio/mp4',
          'content-range': `bytes ${start}-${end}/${stat.size}`,
          'accept-ranges': 'bytes',
          'content-length': String(len),
          'cache-control': 'private, max-age=3600',
        },
      });
    }
  }

  const buf = await fs.readFile(outPath);
  return new Response(buf, {
    status: 200,
    headers: {
      'content-type': 'audio/mp4',
      'accept-ranges': 'bytes',
      'content-length': String(buf.byteLength),
      'cache-control': 'private, max-age=3600',
    },
  });
};
