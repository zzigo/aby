import { api, ownerFor } from '$lib/server/errors';
import { getHealthScanRepository } from '$lib/server/health-scan-repository';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) => api('storage.health-scan.latest', async () => ({
  scan: await getHealthScanRepository().getLatest(ownerFor(event))
}));
