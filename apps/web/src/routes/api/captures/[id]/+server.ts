import { z } from 'zod';
import { AbyError, api, jsonBody, ownerFor } from '$lib/server/errors';
import { getAvRepository } from '$lib/server/av-repository';
import type { RequestHandler } from './$types';

const LabelSchema = z.object({ label: z.string().trim().max(500) }).strict();

export const PATCH: RequestHandler = (event) => api('captures.label', async () => {
  const ownerId = ownerFor(event);
  const input = LabelSchema.safeParse(await jsonBody(event));
  if (!input.success) throw new AbyError('invalid_label', 'A capture label must be text, up to 500 characters', 400);
  return { capture: await getAvRepository().updateCaptureLabel(ownerId, event.params.id, input.data.label) };
});
