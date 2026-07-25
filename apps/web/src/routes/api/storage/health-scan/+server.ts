import { api, ownerFor } from '$lib/server/errors';
import { startHealthScan } from '$lib/server/health-scan-executor';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = (event) => api('storage.health-scan.start', async () => ({
  scan: await startHealthScan(ownerFor(event))
}));
