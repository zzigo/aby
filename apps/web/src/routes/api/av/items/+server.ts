import { AvCatalogCreateSchema } from '@zztt/aby-domain';
import { api, jsonBody, ownerFor } from '$lib/server/errors';
import { getAvRepository } from '$lib/server/av-repository';
import { proposeAvDestination } from '$lib/server/av-tree';
import { readConfig } from '$lib/server/config';
import { assertSourceObjectKey, headWasabiSourceObject } from '$lib/server/storage';
import { getAvInspection } from '$lib/server/av-inspection';
import type { RequestHandler } from './$types';
import { basename, dirname } from 'node:path';

export const GET: RequestHandler = (event) => api('av.items.list', async () => ({
  items: await getAvRepository().listItems(ownerFor(event))
}));

export const POST: RequestHandler = (event) => api('av.items.create', async () => {
  const ownerId = ownerFor(event);
  const body = await jsonBody(event) as Record<string, unknown>;
  const inspectionId = typeof body.inspectionId === 'string' ? body.inspectionId : '';
  const input = AvCatalogCreateSchema.parse(body);
  const config = readConfig();
  const sourceObjectKey = assertSourceObjectKey(input.sourceObjectKey, [config.sourceVideoPrefix]);
  const proposedDest = proposeAvDestination({
    sourceObjectKey, title: input.title, year: input.year, strategy: input.treeStrategy, treeValue: input.treeValue
  });
  const head = await headWasabiSourceObject(sourceObjectKey);
  const inspection = inspectionId ? getAvInspection(ownerId, inspectionId, sourceObjectKey) : null;

  const transcodeVideo = Boolean(body.transcodeVideo);
  let finalDestinationObjectKey = proposedDest;
  let updatedVobParts = inspection?.technicalMetadata.vobParts ?? [];
  if (updatedVobParts.length > 1) {
    const ext = extname(proposedDest).toLowerCase();
    let baseFolder = proposedDest.slice(0, proposedDest.lastIndexOf('.'));
    if (baseFolder.endsWith(' - Part 1')) {
      baseFolder = baseFolder.substring(0, baseFolder.length - 9);
    }
    const dir = baseFolder;
    const baseName = basename(baseFolder);
    
    finalDestinationObjectKey = `${dir}/${baseName} - Part 1${ext}`;
    updatedVobParts = updatedVobParts.map((part, index) => {
      const partExt = extname(part.sourceObjectKey).toLowerCase();
      const targetExt = transcodeVideo ? '.mp4' : partExt;
      return {
        ...part,
        destinationObjectKey: `${dir}/${baseName} - Part ${index + 1}${targetExt}`
      };
    });
  }

  const directory = finalDestinationObjectKey.slice(0, finalDestinationObjectKey.lastIndexOf('/'));
  const selectedSubtitleKeys = Array.isArray(body.selectedSubtitleKeys) ? new Set(body.selectedSubtitleKeys) : null;
  const sidecarSubtitles = (inspection?.sidecarSubtitles ?? [])
    .filter((sidecar) => !selectedSubtitleKeys || selectedSubtitleKeys.has(sidecar.sourceObjectKey))
    .map((sidecar) => ({
      ...sidecar,
      destinationObjectKey: `${directory}/${basename(sidecar.sourceObjectKey)}`
    }));

  const created = await getAvRepository().createItem(ownerId, config.WASABI_BUCKET!, {
    ...input, sourceObjectKey, destinationObjectKey: finalDestinationObjectKey
  }, {
    ...(inspection?.technicalMetadata ?? {}),
    sizeBytes: head.sizeBytes ?? inspection?.technicalMetadata.sizeBytes ?? 0,
    ...(head.contentType ? { contentType: head.contentType } : {}),
    ...(head.etag ? { etag: head.etag } : {}),
    ...(updatedVobParts.length ? { vobParts: updatedVobParts } : {}),
    ...(sidecarSubtitles.length ? { sidecarSubtitles } : {})
  });
  return { ...created, copied: false, message: 'Metadata cataloged. Bytes remain in mov/ until EXECUTE.' };
});
