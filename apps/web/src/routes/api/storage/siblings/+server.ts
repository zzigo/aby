import { z } from 'zod';
import { api, ownerFor } from '$lib/server/errors';
import { listWasabiObjectsUnderPrefix } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const querySchema = z.object({ prefix: z.string().trim().min(1) });

export const GET: RequestHandler = (event) => api('storage.siblings.list', async () => {
  ownerFor(event);
  const { prefix } = querySchema.parse({ prefix: event.url.searchParams.get('prefix') });
  return { files: await listWasabiObjectsUnderPrefix(prefix) };
});
