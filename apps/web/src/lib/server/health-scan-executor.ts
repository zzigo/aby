import { getHealthScanRepository, type HealthScanResult } from './health-scan-repository';
import { mapWithConcurrency } from './concurrency';
import { getRepository } from './repository';
import { headWasabiObjectOrNull } from './storage';
import { readConfig } from './config';

const running = new Set<string>();
const CONCURRENCY = 8;

export async function startHealthScan(ownerId: string) {
  const repository = getHealthScanRepository();
  const existing = await repository.getLatest(ownerId);
  if (existing && existing.state === 'running') return existing;

  const config = readConfig();
  const catalog = await getRepository().listCatalog(ownerId);
  const canonicalAssets = catalog
    .map((item) => item.asset)
    .filter((asset) => asset.objectKey.startsWith(config.storagePrefix));

  const { scan, created } = await repository.create(ownerId, canonicalAssets.length);
  if (!created) return scan;
  running.add(scan.id);

  void (async () => {
    const results: HealthScanResult[] = [];
    let checked = 0;
    try {
      await mapWithConcurrency(canonicalAssets, CONCURRENCY, async (asset) => {
        let status: HealthScanResult['status'];
        let error: string | undefined;
        try {
          const head = await headWasabiObjectOrNull(asset.objectKey);
          status = head ? 'ok' : 'missing';
        } catch (headError) {
          status = 'error';
          error = headError instanceof Error ? headError.message : 'Unknown Wasabi error';
        }
        results.push({ assetId: asset.id, objectKey: asset.objectKey, status, ...(error ? { error } : {}) });
        checked += 1;
        await repository.update(ownerId, scan.id, { checked, results: [...results] });
      });
      await repository.update(ownerId, scan.id, {
        state: 'completed', checked, results, finishedAt: new Date().toISOString()
      });
    } catch (executorError) {
      await repository.update(ownerId, scan.id, {
        state: 'failed',
        error: executorError instanceof Error ? executorError.message : 'Health scan failed',
        finishedAt: new Date().toISOString()
      });
    } finally {
      running.delete(scan.id);
    }
  })();

  return scan;
}
