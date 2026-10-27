import type { AnalysisState, AudioAnalysisDocument } from './types';

export type ClientAnalysisStatus = 'missing' | 'running' | 'failed' | 'ready' | 'unavailable';

export interface ClientAnalysisView {
  status: ClientAnalysisStatus;
  analysis: AudioAnalysisDocument | null;
  error: string;
}

const POLL_MS = 3000;

async function readState(response: Response): Promise<ClientAnalysisView> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code as string | undefined;
    const unavailable = code === 'fixture_analysis_unavailable' || code === 'analyzer_not_found' || code === 'analyzer_unavailable';
    return { status: unavailable ? 'unavailable' : 'failed', analysis: null, error: body?.error?.message ?? 'Analysis unavailable' };
  }
  const state = body as AnalysisState;
  if (state.state === 'ready') return { status: 'ready', analysis: state.analysis, error: '' };
  if (state.state === 'failed') return { status: 'failed', analysis: null, error: state.error };
  return { status: state.state, analysis: null, error: '' };
}

/**
 * Follows the analysis of one library asset: loads it if present and polls while a run is
 * in progress. Returns a controller with `start()` (POST) and `stop()` (cleanup).
 */
export function followAssetAnalysis(assetId: string, onChange: (view: ClientAnalysisView) => void) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const apply = (view: ClientAnalysisView) => {
    if (controller.signal.aborted) return;
    onChange(view);
    clearTimeout(timer);
    if (view.status === 'running') timer = setTimeout(poll, POLL_MS);
  };
  const poll = () => fetch(`/api/assets/${assetId}/analysis`, { signal: controller.signal })
    .then(readState).then(apply)
    .catch((error) => { if (!controller.signal.aborted) apply({ status: 'failed', analysis: null, error: String(error) }); });

  void poll();
  return {
    start: () => {
      onChange({ status: 'running', analysis: null, error: '' });
      return fetch(`/api/assets/${assetId}/analysis`, { method: 'POST', signal: controller.signal })
        .then(readState).then(apply)
        .catch((error) => { if (!controller.signal.aborted) apply({ status: 'failed', analysis: null, error: String(error) }); });
    },
    stop: () => { controller.abort(); clearTimeout(timer); }
  };
}
