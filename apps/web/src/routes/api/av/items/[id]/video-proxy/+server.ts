import { AbyError, api, ownerFor } from '$lib/server/errors';
import { getAvRepository } from '$lib/server/av-repository';
import { startVideoProxy, videoProxyState } from '$lib/server/av-video-proxies';
import type { RequestHandler } from './$types';

async function itemFor(event: Parameters<RequestHandler>[0]) {
  const item = await getAvRepository().getItem(ownerFor(event), event.params.id);
  if (!item) throw new AbyError('av_item_not_found', 'AV item not found', 404);
  const partIndex = event.url.searchParams.has('part') ? Number(event.url.searchParams.get('part')) - 1 : 0;
  if (Array.isArray(item.technicalMetadata.vobParts) && item.technicalMetadata.vobParts.length > 0) {
    const part = item.technicalMetadata.vobParts[partIndex];
    if (part) {
      return {
        ...item,
        id: `${item.id}-part-${partIndex + 1}`,
        sourceObjectKey: part.sourceObjectKey,
        destinationObjectKey: part.destinationObjectKey,
        technicalMetadata: {
          ...item.technicalMetadata,
          sizeBytes: part.sizeBytes,
          vobParts: undefined
        }
      };
    }
  }
  return item;
}

export const GET: RequestHandler = (event) => api('av.video-proxy.state', async () => ({
  proxy: await videoProxyState(await itemFor(event))
}));

export const POST: RequestHandler = (event) => api('av.video-proxy.start', async () => ({
  proxy: await startVideoProxy(await itemFor(event))
}));
