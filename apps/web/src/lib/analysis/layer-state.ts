import { writable } from 'svelte/store';
import { ANALYSIS_LAYERS, type AnalysisLayerKey } from './layers';

const STORAGE_KEY = 'aby.analysis.layers.v1';
const DEFAULT_LAYERS: AnalysisLayerKey[] = ['loudness', 'zones'];

function initial(): Set<AnalysisLayerKey> {
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const keys = (JSON.parse(stored) as string[]).filter((key): key is AnalysisLayerKey => ANALYSIS_LAYERS.some((layer) => layer.key === key));
      return new Set(keys);
    }
  } catch {
    // Storage may be unavailable (private mode, blocked site data); fall back to defaults.
  }
  return new Set(DEFAULT_LAYERS);
}

export const activeLayers = writable<Set<AnalysisLayerKey>>(initial());

activeLayers.subscribe((layers) => {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify([...layers]));
  } catch {
    // Persisting the selection is a convenience only.
  }
});

export function toggleLayer(key: AnalysisLayerKey) {
  activeLayers.update((layers) => {
    const next = new Set(layers);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
}

export function toggleAllLayers() {
  activeLayers.update((layers) => layers.size ? new Set() : new Set(ANALYSIS_LAYERS.map((layer) => layer.key)));
}

/** Maps digit keys to layer toggles; returns true when the event was consumed. */
export function handleLayerHotkey(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (target?.matches('input, textarea, select, [contenteditable="true"]') || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key === '0') { toggleAllLayers(); return true; }
  const layer = ANALYSIS_LAYERS.find((candidate) => candidate.hotkey === event.key);
  if (!layer) return false;
  toggleLayer(layer.key);
  return true;
}
