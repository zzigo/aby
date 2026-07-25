import type { RequestHandler } from '@sveltejs/kit';
import { AbyError, api, ownerFor } from '$lib/server/errors';
import { getMediaRelocationRepository } from '$lib/server/media-relocation-repository';

export const DELETE: RequestHandler = (event) => api('storage.operation.dismiss', async () => {
  const result = await getMediaRelocationRepository().deleteOne(ownerFor(event), event.params.id!);
  if (!result.deleted) throw new AbyError('relocation_not_found', 'Storage relocation not found', 404);
  return { deleted: true };
});
