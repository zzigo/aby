import { writable } from 'svelte/store';

export type CoverFinish = 'raw' | 'editorial' | 'vivid' | 'archive';

export const COVER_FINISH_OPTIONS: ReadonlyArray<{ id: CoverFinish; label: string; hint: string }> = [
  { id: 'raw', label: 'Raw', hint: 'Original artwork untouched' },
  { id: 'editorial', label: 'Editorial', hint: 'Balanced contrast, soft ambient glow & sleeve rim' },
  { id: 'vivid', label: 'Vivid', hint: 'Richer tone, stronger glow & specular sheen' },
  { id: 'archive', label: 'Archive', hint: 'Subtle warm print tone for historical sleeves' }
];

const STORAGE_KEY = 'aby.cover-finish';

function isCoverFinish(value: unknown): value is CoverFinish {
  return value === 'raw' || value === 'editorial' || value === 'vivid' || value === 'archive';
}

function readInitial(): CoverFinish {
  if (typeof window === 'undefined') return 'editorial';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return isCoverFinish(saved) ? saved : 'editorial';
  } catch {
    return 'editorial';
  }
}

function createCoverFinishStore() {
  const { subscribe, set: rawSet } = writable<CoverFinish>(readInitial());

  function set(value: CoverFinish) {
    rawSet(value);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(STORAGE_KEY, value);
      } catch {
        // ignore storage quota / private mode errors
      }
    }
  }

  function cycle() {
    let current: CoverFinish = 'editorial';
    subscribe((v) => (current = v))();
    const idx = COVER_FINISH_OPTIONS.findIndex((o) => o.id === current);
    const next = COVER_FINISH_OPTIONS[(idx + 1) % COVER_FINISH_OPTIONS.length]?.id ?? 'editorial';
    set(next);
  }

  function hydrate() {
    rawSet(readInitial());
  }

  return { subscribe, set, cycle, hydrate };
}

export const coverFinish = createCoverFinishStore();
