import { createHmac, timingSafeEqual } from 'node:crypto';
import { AbyError } from './errors';
import { readConfig } from './config';
import { assertAbyObjectKey } from './storage';

function signature(mp4Key: string, exp: number): string {
  const secret = readConfig().WASABI_SECRET_ACCESS_KEY;
  if (!secret) throw new AbyError('wasabi_not_configured', 'Wasabi credentials are not configured for Aby', 503);
  return createHmac('sha256', secret).update(`${mp4Key}:${exp}`).digest('hex').slice(0, 32);
}

export function signMovieStreamUrl(mp4Key: string, ttlSec = 6 * 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `/api/av/movies/stream?key=${encodeURIComponent(mp4Key)}&exp=${exp}&sig=${signature(mp4Key, exp)}`;
}

export function verifyMovieStreamUrl(url: URL): string {
  const mp4Key = assertAbyObjectKey(url.searchParams.get('key') ?? '', 'aby/mov/');
  const exp = Number(url.searchParams.get('exp') ?? '0');
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) {
    throw new AbyError('stream_link_expired', 'Stream link expired', 403);
  }
  const given = Buffer.from(url.searchParams.get('sig') ?? '');
  const expected = Buffer.from(signature(mp4Key, exp));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new AbyError('stream_signature_invalid', 'Invalid stream signature', 403);
  }
  return mp4Key;
}
