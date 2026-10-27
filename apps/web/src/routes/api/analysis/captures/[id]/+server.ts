import { api, ownerFor } from '$lib/server/errors';
import { captureOwnerFor, deleteCapture, getCapture } from '$lib/server/analysis-captures';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) => api('analysis.capture.get', async () =>
  getCapture(captureOwnerFor(event), event.params.id));

export const DELETE: RequestHandler = (event) => api('analysis.capture.delete', async () => {
  await deleteCapture(ownerFor(event), event.params.id);
  return { deleted: true };
});
