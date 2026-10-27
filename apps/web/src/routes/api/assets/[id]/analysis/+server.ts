import { api, AbyError, ownerFor } from '$lib/server/errors';
import { audioAnalysisState, startAssetAnalysis } from '$lib/server/audio-analysis';
import { getRepository } from '$lib/server/repository';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) => api('asset.audio_analysis.get', async () => {
  const ownerId = ownerFor(event);
  const repository = getRepository();
  const asset = await repository.getAsset(ownerId, event.params.id);
  if (!asset) throw new AbyError('asset_not_found', 'Asset not found', 404);
  return { assetId: asset.id, checksumSha256: asset.checksumSha256, ...await audioAnalysisState(ownerId, asset, repository) };
});

export const POST: RequestHandler = (event) => api('asset.audio_analysis.start', async () => {
  const ownerId = ownerFor(event);
  const repository = getRepository();
  const asset = await repository.getAsset(ownerId, event.params.id);
  if (!asset) throw new AbyError('asset_not_found', 'Asset not found', 404);
  const current = await audioAnalysisState(ownerId, asset, repository);
  const force = event.url.searchParams.get('force') === '1';
  const state = current.state === 'ready' && !force ? current : startAssetAnalysis(ownerId, asset, repository);
  return Response.json({ assetId: asset.id, checksumSha256: asset.checksumSha256, ...state }, { status: state.state === 'running' ? 202 : 200 });
});
