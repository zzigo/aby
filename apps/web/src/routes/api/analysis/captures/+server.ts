import { api, ownerFor } from '$lib/server/errors';
import { captureOwnerFor, createCapture, listCaptures } from '$lib/server/analysis-captures';
import type { AnalysisCapture } from '$lib/analysis/types';
import type { RequestHandler } from './$types';

const SOURCES = new Set<AnalysisCapture['source']>(['blackhole-cli', 'browser', 'upload']);

export const GET: RequestHandler = (event) => api('analysis.captures.list', async () => ({
  captures: await listCaptures(ownerFor(event))
}));

/** Raw audio body; label and source travel in the query string so CLI and browser share one call. */
export const POST: RequestHandler = (event) => api('analysis.captures.create', async () => {
  const ownerId = captureOwnerFor(event);
  const requested = event.url.searchParams.get('source') as AnalysisCapture['source'] | null;
  const capture = await createCapture(ownerId, {
    label: event.url.searchParams.get('label') ?? '',
    source: requested && SOURCES.has(requested) ? requested : 'upload',
    contentType: event.request.headers.get('content-type') ?? 'application/octet-stream',
    body: event.request.body
  });
  return Response.json({ capture }, { status: 202 });
});
