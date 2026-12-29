import { AbyError, ownerFor } from '$lib/server/errors';
import { assertAbyObjectKey, readWasabiArtifactText } from '$lib/server/storage';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
  ownerFor(event);
  const rawKey = event.url.searchParams.get('key') ?? '';
  const vttKey = assertAbyObjectKey(rawKey, 'aby/mov/');
  if (!vttKey.toLowerCase().endsWith('.vtt')) {
    throw new AbyError('invalid_subtitle_key', 'Only WebVTT files are supported', 400);
  }
  const text = await readWasabiArtifactText(vttKey);
  return new Response(text, {
    status: 200,
    headers: {
      'content-type': 'text/vtt; charset=utf-8',
      'cache-control': 'private, max-age=3600',
    },
  });
};
