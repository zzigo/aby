import { get, writable } from 'svelte/store';

export type PlaybackMode = 'continuous' | 'loop-track' | 'random';

export interface PlaybackContextItem {
  assetId: string;
  title: string;
  subtitle: string;
  albumId?: string;
  trackNumber?: number;
}

export interface PlaybackItem extends PlaybackContextItem {
  url: string;
  startTimeMs?: number;
  endTimeMs?: number;
}

export interface PlaybackLoop {
  assetId: string;
  startTimeMs: number;
  endTimeMs: number;
}

export interface StandbyPlaybackItem extends PlaybackContextItem {
  durationMs?: number;
}

export const currentPlayback = writable<PlaybackItem | null>(null);
export const standbyPlayback = writable<StandbyPlaybackItem | null>(null);
export const currentPlaybackTimeMs = writable<number>(0);
export const playbackIsPlaying = writable<boolean>(false);
export const playbackMode = writable<PlaybackMode>('continuous');
export const playbackLoop = writable<PlaybackLoop | null>(null);
const playbackCatalog = writable<PlaybackContextItem[]>([]);

function trackOrder(left: PlaybackContextItem, right: PlaybackContextItem) {
  return (left.trackNumber ?? Number.MAX_SAFE_INTEGER) - (right.trackNumber ?? Number.MAX_SAFE_INTEGER)
    || left.title.localeCompare(right.title, undefined, { numeric: true });
}

export function setPlaybackCatalog(items: PlaybackContextItem[]): void {
  playbackCatalog.set(items);
}

export function nextPlaybackItem(
  catalog: PlaybackContextItem[],
  current: PlaybackContextItem,
  mode: PlaybackMode,
  random: () => number = Math.random
): PlaybackContextItem | null {
  if (mode === 'loop-track') return current;
  if (mode === 'random') {
    const candidates = catalog.length > 1
      ? catalog.filter((item) => item.assetId !== current.assetId)
      : catalog;
    if (!candidates.length) return null;
    return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))] ?? null;
  }
  if (!current.albumId) return null;
  const album = catalog.filter((item) => item.albumId === current.albumId).sort(trackOrder);
  const currentIndex = album.findIndex((item) => item.assetId === current.assetId);
  return currentIndex >= 0 ? album[currentIndex + 1] ?? null : null;
}

let playbackRequestSeq = 0;

function primePersistentAudio(): void {
  if (typeof document === 'undefined') return;
  const audio = document.querySelector<HTMLAudioElement>('.persistent-player-audio');
  if (!audio) return;
  // Touching load()/play() synchronously inside the user gesture unlocks iOS Safari
  // so the subsequent async src swap plays reliably without requiring a second tap.
  try {
    if (audio.paused && !audio.src) {
      audio.muted = true;
      const p = audio.play();
      if (p) {
        p.then(() => {
          audio.pause();
          audio.muted = false;
        }).catch(() => {
          audio.muted = false;
        });
      }
    }
  } catch {
    audio.muted = false;
  }
}

async function fetchJsonSafe(url: string): Promise<{ ok: boolean; body: any }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    const ct = response.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      return { ok: response.ok, body: await response.json() };
    }
    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 600));
      continue;
    }
    return {
      ok: false,
      body: { error: { message: response.status === 401 || response.redirected ? 'Session expired — reload to sign in' : `Server returned non-JSON (${response.status}) — try again` } }
    };
  }
  return { ok: false, body: { error: { message: 'Playback request failed' } } };
}

async function loadContextPlayback(item: PlaybackContextItem): Promise<void> {
  const seq = ++playbackRequestSeq;
  primePersistentAudio();
  const { ok, body } = await fetchJsonSafe(`/api/assets/${encodeURIComponent(item.assetId)}/playback`);
  if (seq !== playbackRequestSeq) return;
  if (!ok) throw new Error(body.error?.message ?? 'Playback URL could not be issued');
  currentPlayback.set({ ...item, url: body.url });
}

export async function advancePlayback(): Promise<boolean> {
  const current = get(currentPlayback);
  if (!current) return false;
  const next = nextPlaybackItem(get(playbackCatalog), current, get(playbackMode));
  if (!next) return false;
  await loadContextPlayback(next);
  return true;
}

export async function stepPlayback(direction: -1 | 1): Promise<boolean> {
  const current = get(currentPlayback);
  if (!current) return false;
  const catalog = get(playbackCatalog);
  const ordered = current.albumId
    ? catalog.filter((item) => item.albumId === current.albumId).sort(trackOrder)
    : catalog;
  const index = ordered.findIndex((item) => item.assetId === current.assetId);
  const next = index >= 0 ? ordered[index + direction] : undefined;
  if (!next) return false;
  playbackLoop.set(null);
  await loadContextPlayback(next);
  return true;
}

export async function loadPlayback(
  assetId: string,
  title: string,
  subtitle: string,
  context: Pick<PlaybackContextItem, 'albumId' | 'trackNumber'> = {}
): Promise<void> {
  await loadContextPlayback({ assetId, title, subtitle, ...context });
}

export async function loadSegmentPlayback(
  assetId: string,
  title: string,
  subtitle: string,
  startTimeMs: number,
  endTimeMs: number
): Promise<void> {
  const seq = ++playbackRequestSeq;
  primePersistentAudio();
  const { ok, body } = await fetchJsonSafe(`/api/assets/${encodeURIComponent(assetId)}/playback`);
  if (seq !== playbackRequestSeq) return;
  if (!ok) throw new Error(body.error?.message ?? 'Playback URL could not be issued');
  currentPlayback.set({ assetId, title, subtitle, url: body.url, startTimeMs, endTimeMs });
}
