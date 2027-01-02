<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { viewVideo } from '$lib/view-video';

  interface SubtitleTrack {
    key: string;
    lang: string;
    label: string;
    url: string;
  }

  interface MovieItem {
    id: string;
    title: string;
    year: number | null;
    director: string;
    mp4Key: string;
    sizeBytes: number;
    posterUrl: string | null;
    subtitles: SubtitleTrack[];
  }

  interface AudioTrack {
    index: number;
    audioIndex: number;
    lang: string;
    label: string;
    fallbackUrl: string;
  }

  interface MovieDbInfo {
    title: string;
    originalTitle: string;
    year: number | null;
    runtimeMin: number | null;
    tagline: string;
    overview: string;
    genres: string[];
    countries: string[];
    directors: string[];
    writers: string[];
    composers: string[];
    cinematography: string[];
    cast: Array<{ name: string; character: string }>;
    posterUrl: string | null;
    imdbId: string | null;
    tmdbId: string | null;
    voteAverage: number | null;
  }

  interface SubCandidate {
    fileId: number;
    lang: string;
    release: string;
    downloads: number;
    hearingImpaired: boolean;
  }

  interface CaptureInterval {
    id: string;
    startSec: number;
    endSec: number;
    label: string;
    createdAt: string;
  }

  interface CinemaTorrentHit {
    id: string;
    source: 'yts' | 'prowlarr' | 'bitmagnet' | 'knaben';
    indexer: string;
    title: string;
    year: number | null;
    quality: string;
    languages?: string[];
    sizeBytes: number;
    seeders: number;
    magnetUrl: string;
    infoHash: string;
    posterUrl: string | null;
    imdbId: string | null;
  }

  interface SeriesEpisode {
    code: string;
    movie: MovieItem;
  }

  interface CatalogEntry {
    id: string;
    kind: 'movie' | 'series';
    title: string;
    year: number | null;
    director: string;
    posterUrl: string | null;
    movie: MovieItem;
    episodes: SeriesEpisode[];
  }

  const EP_RE = /^(.+?)\s+(S\d{1,2}E\d{1,2})$/i;

  function seriesStorageKey(seriesId: string) {
    return `aby.series.lastEp:${seriesId}`;
  }

  let movies = $state<MovieItem[]>([]);
  let loading = $state(true);
  let errorMsg = $state('');
  let activeSeries = $state<CatalogEntry | null>(null);

  const catalogEntries = $derived.by((): CatalogEntry[] => {
    const seriesMap = new Map<string, CatalogEntry>();
    const singles: CatalogEntry[] = [];

    for (const m of movies) {
      const match = m.title.match(EP_RE);
      if (match) {
        const showTitle = match[1].trim();
        const epCode = match[2].toUpperCase();
        const key = showTitle.toLowerCase();
        let entry = seriesMap.get(key);
        if (!entry) {
          entry = {
            id: `series:${key}`,
            kind: 'series',
            title: showTitle,
            year: m.year,
            director: m.director,
            posterUrl: m.posterUrl,
            movie: m,
            episodes: [],
          };
          seriesMap.set(key, entry);
        }
        entry.episodes.push({ code: epCode, movie: m });
        if (!entry.posterUrl && m.posterUrl) entry.posterUrl = m.posterUrl;
      } else {
        singles.push({
          id: m.id,
          kind: 'movie',
          title: m.title,
          year: m.year,
          director: m.director,
          posterUrl: m.posterUrl,
          movie: m,
          episodes: [],
        });
      }
    }

    for (const entry of seriesMap.values()) {
      entry.episodes.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
      entry.movie = entry.episodes[0].movie;
    }

    return [...singles, ...seriesMap.values()].sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { numeric: true })
    );
  });

  // Ghost Cinema torrent search modal (admin-only, local magnets only)
  let searchOpen = $state(false);
  let searchQuery = $state('');
  let searchLoading = $state(false);
  let searchError = $state('');
  let searchHits = $state<CinemaTorrentHit[]>([]);
  let searchSources = $state<Record<string, number>>({});
  let searchSourceFilter = $state<'all' | 'yts' | 'prowlarr' | 'bitmagnet' | 'knaben'>('all');
  let searchSort = $state<'seeds' | 'year' | 'size'>('seeds');
  let copiedId = $state('');

  const visibleSearchHits = $derived.by(() => {
    const base = searchSourceFilter === 'all'
      ? searchHits
      : searchHits.filter((h) => h.source === searchSourceFilter);
    return [...base].sort((a, b) => {
      if (searchSort === 'year') return (b.year ?? 0) - (a.year ?? 0) || b.seeders - a.seeders;
      if (searchSort === 'size') return b.sizeBytes - a.sizeBytes;
      return b.seeders - a.seeders;
    });
  });

  function fmtBytes(bytes: number): string {
    if (!bytes) return '—';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
    return `${Math.round(bytes / 1e6)} MB`;
  }

  async function runCinemaSearch(event?: SubmitEvent) {
    event?.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 2) return;
    searchLoading = true;
    searchError = '';
    searchHits = [];
    searchSources = {};
    try {
      const res = await fetch(`/api/av/movies/search?q=${encodeURIComponent(q)}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? 'Search failed');
      searchHits = body.hits ?? [];
      searchSources = body.sources ?? {};
    } catch (err) {
      searchError = err instanceof Error ? err.message : 'Search failed';
    } finally {
      searchLoading = false;
    }
  }

  async function copyMagnet(hit: CinemaTorrentHit) {
    try {
      await navigator.clipboard.writeText(hit.magnetUrl);
      copiedId = hit.id;
      setTimeout(() => { if (copiedId === hit.id) copiedId = ''; }, 1600);
    } catch { /* ignore */ }
  }

  let active = $state<MovieItem | null>(null);
  let videoUrl = $state('');
  let fallbackVideoUrl = '';
  // iOS 27 rejects the whole video (MediaError 4) if a <track> child exists while the source loads.
  let mountedTracksFor = $state('');
  let audioTracks = $state<AudioTrack[]>([]);
  let selectedAudioIdx = $state(0);
  let selectedSubKey = $state('');
  let secondarySubKey = $state('');
  let lastSubKey = $state('');
  let lastSecondarySubKey = $state('');
  let primaryCueText = $state('');
  let secondaryCueText = $state('');
  let nativeIosFs = $state(false);
  let playbackRate = $state(1);

  interface ParsedCue {
    start: number;
    end: number;
    text: string;
  }

  interface SubBoxLayout {
    x: number; // percent 6..94
    y: number; // percent 8..94
    scale: number; // snapped scale
    bgAlpha: number; // 0..0.95 background opacity
  }

  const SCALE_STEPS = [0.65, 0.75, 0.85, 1.0, 1.15, 1.3, 1.5, 1.75, 2.0];
  const DEFAULT_SUB_LAYOUT: { primary: SubBoxLayout; secondary: SubBoxLayout } = {
    primary: { x: 50, y: 88, scale: 1.0, bgAlpha: 0.45 },
    secondary: { x: 50, y: 76, scale: 0.9, bgAlpha: 0.45 },
  };
  const SUB_LAYOUT_STORAGE_KEY = 'aby.movie.subLayout.v1';

  let subLayout = $state<{ primary: SubBoxLayout; secondary: SubBoxLayout }>({
    primary: { ...DEFAULT_SUB_LAYOUT.primary },
    secondary: { ...DEFAULT_SUB_LAYOUT.secondary },
  });
  let draggingSub = $state<'primary' | 'secondary' | null>(null);
  let dragMode = $state<'move' | 'scale' | 'alpha'>('move');
  let dragStart = { clientX: 0, clientY: 0, x: 50, y: 88, scaleIdx: 3, bgAlpha: 0.45, stageW: 1, stageH: 1 };

  const vttCueCache = new Map<string, ParsedCue[]>();
  let primaryCues: ParsedCue[] = [];
  let secondaryCues: ParsedCue[] = [];
  let stageVideoWrapEl = $state<HTMLElement | null>(null);
  let loadingPlay = $state(false);
  let controlsVisible = $state(true);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  // Minimal popovers & right info sidebar
  let openMenu = $state<'audio' | 'sub' | 'episodes' | null>(null);
  let infoOpen = $state(false);
  let infoLoading = $state(false);
  let dbInfo = $state<MovieDbInfo | null>(null);

  // OpenSubtitles search state
  let subSearching = $state(false);
  let subInstalling = $state<number | null>(null);
  let subCandidates = $state<SubCandidate[]>([]);
  let subNotice = $state('');

  // Capture interval state
  let captureIn = $state<number | null>(null);
  let captureOut = $state<number | null>(null);
  let captureLabel = $state('');
  let captures = $state<CaptureInterval[]>([]);
  let savingCapture = $state(false);

  // Subtle shortcut toast
  let toastText = $state('');
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  let stageEl = $state<HTMLElement | null>(null);
  let videoEl = $state<HTMLVideoElement | null>(null);
  let altAudioEl = $state<HTMLAudioElement | null>(null);
  let usingAltAudio = $state(false);

  function showToast(text: string) {
    toastText = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastText = '';
    }, 1800);
  }

  function fmtTime(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  // Expose the theater video so the global bottom bar can act as the video control bar.
  $effect(() => {
    if (active && videoEl) {
      viewVideo.set({
        element: videoEl,
        title: active.title,
        subtitle: [active.year ? String(active.year) : '', active.director ?? ''].filter(Boolean).join(' · ') || 'Video'
      });
    } else {
      viewVideo.set(null);
    }
    return () => viewVideo.set(null);
  });

  onMount(async () => {
    try {
      const savedLayout = localStorage.getItem(SUB_LAYOUT_STORAGE_KEY);
      if (savedLayout) {
        const parsed = JSON.parse(savedLayout);
        if (parsed?.primary && parsed?.secondary) {
          subLayout = {
            primary: {
              x: Number(parsed.primary.x) || DEFAULT_SUB_LAYOUT.primary.x,
              y: Number(parsed.primary.y) || DEFAULT_SUB_LAYOUT.primary.y,
              scale: Number(parsed.primary.scale) || DEFAULT_SUB_LAYOUT.primary.scale,
              bgAlpha: typeof parsed.primary.bgAlpha === 'number' ? parsed.primary.bgAlpha : DEFAULT_SUB_LAYOUT.primary.bgAlpha,
            },
            secondary: {
              x: Number(parsed.secondary.x) || DEFAULT_SUB_LAYOUT.secondary.x,
              y: Number(parsed.secondary.y) || DEFAULT_SUB_LAYOUT.secondary.y,
              scale: Number(parsed.secondary.scale) || DEFAULT_SUB_LAYOUT.secondary.scale,
              bgAlpha: typeof parsed.secondary.bgAlpha === 'number' ? parsed.secondary.bgAlpha : DEFAULT_SUB_LAYOUT.secondary.bgAlpha,
            },
          };
        }
      }
    } catch { /* ignore */ }
    try {
      const res = await fetch('/api/av/movies');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? 'Could not load movies');
      movies = body.movies ?? [];
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not load movies';
    } finally {
      loading = false;
    }
  });

  function wakeControls() {
    controlsVisible = true;
    clearTimeout(hideTimer);
    if (active && !openMenu && !infoOpen) {
      hideTimer = setTimeout(() => {
        if (videoEl && !videoEl.paused && !openMenu && !infoOpen) controlsVisible = false;
      }, 2800);
    }
  }

  async function loadMovieInfo(movie: MovieItem) {
    infoLoading = true;
    dbInfo = null;
    try {
      const qs = new URLSearchParams({ title: movie.title });
      if (movie.year) qs.set('year', String(movie.year));
      const res = await fetch(`/api/av/movies/info?${qs.toString()}`);
      const body = await res.json();
      if (res.ok) dbInfo = body.info ?? null;
    } catch {
      /* ignore */
    } finally {
      infoLoading = false;
    }
  }

  async function loadCaptures(movie: MovieItem) {
    captures = [];
    try {
      const res = await fetch(`/api/av/movies/captures?key=${encodeURIComponent(movie.mp4Key)}`);
      const body = await res.json();
      if (res.ok) captures = body.captures ?? [];
    } catch {
      /* ignore */
    }
  }

  function defaultSubStorageKey(mp4Key: string) {
    return `aby.movie.defaultSub:${mp4Key}`;
  }

  function secondarySubStorageKey(mp4Key: string) {
    return `aby.movie.secondarySub:${mp4Key}`;
  }

  function openCatalogEntry(entry: CatalogEntry) {
    if (entry.kind === 'series' && entry.episodes.length > 0) {
      let chosen = entry.episodes[0].movie;
      try {
        const lastId = localStorage.getItem(seriesStorageKey(entry.id));
        const found = entry.episodes.find((e) => e.movie.id === lastId);
        if (found) chosen = found.movie;
      } catch { /* ignore */ }
      void openMovie(chosen, entry);
    } else {
      void openMovie(entry.movie, null);
    }
  }

  function playNextEpisode() {
    if (!activeSeries || !active) return;
    const idx = activeSeries.episodes.findIndex((e) => e.movie.id === active!.id);
    if (idx >= 0 && idx + 1 < activeSeries.episodes.length) {
      const next = activeSeries.episodes[idx + 1];
      showToast(`Next: ${next.code}`);
      void openMovie(next.movie, activeSeries);
    }
  }

  async function openMovie(movie: MovieItem, series: CatalogEntry | null = null) {
    activeSeries = series;
    if (series) {
      try {
        localStorage.setItem(seriesStorageKey(series.id), movie.id);
      } catch { /* ignore */ }
    }
    active = movie;
    videoUrl = '';
    fallbackVideoUrl = '';
    mountedTracksFor = '';
    audioTracks = [];
    selectedAudioIdx = 0;
    playbackRate = 1;
    const savedSub = typeof localStorage !== 'undefined' ? localStorage.getItem(defaultSubStorageKey(movie.mp4Key)) : null;
    const validSaved = savedSub && movie.subtitles.some((s) => s.key === savedSub) ? savedSub : '';
    selectedSubKey = validSaved || movie.subtitles[0]?.key || '';
    const savedSec = typeof localStorage !== 'undefined' ? localStorage.getItem(secondarySubStorageKey(movie.mp4Key)) : null;
    secondarySubKey = savedSec && savedSec !== selectedSubKey && movie.subtitles.some((s) => s.key === savedSec) ? savedSec : '';
    lastSubKey = selectedSubKey;
    lastSecondarySubKey = secondarySubKey;
    primaryCueText = '';
    secondaryCueText = '';
    primaryCues = [];
    secondaryCues = [];
    nativeIosFs = false;
    usingAltAudio = false;
    openMenu = null;
    infoOpen = false;
    subCandidates = [];
    subNotice = '';
    captureIn = null;
    captureOut = null;
    captureLabel = '';
    loadingPlay = true;
    wakeControls();

    void loadMovieInfo(movie);
    void loadCaptures(movie);
    void refreshLoadedSubtitles();

    try {
      const res = await fetch(`/api/av/movies/play?key=${encodeURIComponent(movie.mp4Key)}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? 'Could not start playback');
      videoUrl = body.videoUrl;
      fallbackVideoUrl = body.directUrl ?? '';
      audioTracks = body.audioTracks ?? [];
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Playback error';
      active = null;
    } finally {
      loadingPlay = false;
    }
  }

  function handleVideoError() {
    if (fallbackVideoUrl) {
      videoUrl = fallbackVideoUrl;
      fallbackVideoUrl = '';
      return;
    }
    const code = videoEl?.error?.code;
    const detail =
      code === 1 ? 'Playback aborted'
      : code === 2 ? 'Network error loading video'
      : code === 3 ? 'Video decode error'
      : code === 4 ? 'Video source or codec not supported'
      : 'Video playback error';
    showToast(detail);
  }

  function closeMovie() {
    viewVideo.set(null);
    clearTimeout(hideTimer);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    if (altAudioEl) {
      altAudioEl.pause();
      altAudioEl.removeAttribute('src');
    }
    if (videoEl) {
      videoEl.pause();
      videoEl.removeAttribute('src');
    }
    active = null;
    activeSeries = null;
    videoUrl = '';
    fallbackVideoUrl = '';
    mountedTracksFor = '';
    openMenu = null;
    infoOpen = false;
    usingAltAudio = false;
  }

  function toggleFullscreen() {
    if (!stageEl) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (stageEl.requestFullscreen) {
      void stageEl.requestFullscreen().catch(() => {});
    } else if (videoEl && (videoEl as any).webkitEnterFullscreen) {
      (videoEl as any).webkitEnterFullscreen();
    }
  }

  function parseVttTimestamp(raw: string): number {
    const cleaned = raw.trim().replace(',', '.');
    const parts = cleaned.split(':').map(Number);
    if (parts.some((n) => Number.isNaN(n))) return -1;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return -1;
  }

  function parseVtt(raw: string): ParsedCue[] {
    const cues: ParsedCue[] = [];
    const blocks = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trimEnd());
      const arrowIdx = lines.findIndex((l) => l.includes('-->'));
      if (arrowIdx < 0) continue;
      const [startStr, endPart] = lines[arrowIdx].split('-->');
      if (!startStr || !endPart) continue;
      const start = parseVttTimestamp(startStr);
      const end = parseVttTimestamp(endPart.trim().split(/\s+/)[0]);
      if (start < 0 || end < 0) continue;
      const text = lines
        .slice(arrowIdx + 1)
        .join('\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim();
      if (text) cues.push({ start, end, text });
    }
    return cues;
  }

  async function fetchParsedCues(sub: SubtitleTrack): Promise<ParsedCue[]> {
    const cached = vttCueCache.get(sub.key);
    if (cached) return cached;
    try {
      const res = await fetch(sub.url);
      if (!res.ok) return [];
      const text = await res.text();
      const parsed = parseVtt(text);
      vttCueCache.set(sub.key, parsed);
      return parsed;
    } catch {
      return [];
    }
  }

  function activeCueTextAt(cues: ParsedCue[], t: number): string {
    if (!cues.length) return '';
    const hits: string[] = [];
    for (let i = 0; i < cues.length; i += 1) {
      const c = cues[i];
      if (t >= c.start && t <= c.end) hits.push(c.text);
    }
    return hits.join('\n');
  }

  function syncSubtitleCues() {
    if (!videoEl || !active) {
      primaryCueText = '';
      secondaryCueText = '';
      return;
    }
    const t = videoEl.currentTime;
    primaryCueText = selectedSubKey ? activeCueTextAt(primaryCues, t) : '';
    secondaryCueText = secondarySubKey ? activeCueTextAt(secondaryCues, t) : '';
  }

  async function refreshLoadedSubtitles() {
    if (!active) return;
    const pSub = selectedSubKey ? active.subtitles.find((s) => s.key === selectedSubKey) : undefined;
    const sSub = secondarySubKey ? active.subtitles.find((s) => s.key === secondarySubKey) : undefined;
    const [pLoaded, sLoaded] = await Promise.all([
      pSub ? fetchParsedCues(pSub) : Promise.resolve([]),
      sSub ? fetchParsedCues(sSub) : Promise.resolve([]),
    ]);
    primaryCues = pLoaded;
    secondaryCues = sLoaded;
    syncSubtitleCues();
  }

  async function handleLoadedMetadata() {
    mountedTracksFor = videoUrl;
    await tick();
    applyTrackModes();
  }

  function applyTrackModes() {
    void refreshLoadedSubtitles();
    if (!videoEl || !active) return;
    const sidecars = [...videoEl.querySelectorAll('track')].map((el) => el.track);
    for (const track of Array.from(videoEl.textTracks)) {
      // Some MP4s carry their own text tracks, so textTracks indices do not match the sidecars.
      const subKey = active.subtitles[sidecars.indexOf(track)]?.key;
      const isPrimary = Boolean(selectedSubKey && subKey === selectedSubKey);
      // Native tracks stay disabled so our custom dual overlay never doubles up;
      // only enable primary native track if iPhone enters native webkit fullscreen.
      track.mode = nativeIosFs && isPrimary ? 'showing' : 'disabled';
    }
  }

  function persistSubLayout() {
    try {
      localStorage.setItem(SUB_LAYOUT_STORAGE_KEY, JSON.stringify(subLayout));
    } catch { /* ignore */ }
  }

  function resetSubLayout() {
    subLayout = {
      primary: { ...DEFAULT_SUB_LAYOUT.primary },
      secondary: { ...DEFAULT_SUB_LAYOUT.secondary },
    };
    persistSubLayout();
    showToast('Subtitle layout reset');
  }

  function nearestScaleIdx(val: number): number {
    let best = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < SCALE_STEPS.length; i += 1) {
      const d = Math.abs(SCALE_STEPS[i] - val);
      if (d < bestDiff) { bestDiff = d; best = i; }
    }
    return best;
  }

  function stepSubScale(slot: 'primary' | 'secondary', delta: number) {
    const idx = nearestScaleIdx(subLayout[slot].scale);
    const next = SCALE_STEPS[Math.max(0, Math.min(SCALE_STEPS.length - 1, idx + delta))];
    subLayout[slot] = { ...subLayout[slot], scale: next };
    persistSubLayout();
    showToast(`Sub ${slot === 'primary' ? '1' : '2'}: ${next}×`);
  }

  function startSubDrag(e: PointerEvent, slot: 'primary' | 'secondary') {
    if (!stageVideoWrapEl) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const rect = stageVideoWrapEl.getBoundingClientRect();
    draggingSub = slot;
    dragMode = e.altKey && e.shiftKey ? 'alpha' : e.shiftKey ? 'scale' : 'move';
    dragStart = {
      clientX: e.clientX,
      clientY: e.clientY,
      x: subLayout[slot].x,
      y: subLayout[slot].y,
      scaleIdx: nearestScaleIdx(subLayout[slot].scale),
      bgAlpha: subLayout[slot].bgAlpha,
      stageW: Math.max(1, rect.width),
      stageH: Math.max(1, rect.height),
    };
  }

  function moveSubDrag(e: PointerEvent, slot: 'primary' | 'secondary') {
    if (draggingSub !== slot) return;
    e.preventDefault();
    e.stopPropagation();
    const dx = e.clientX - dragStart.clientX;
    const dy = e.clientY - dragStart.clientY;
    if (dragMode === 'alpha' || (e.altKey && e.shiftKey)) {
      // Alt+Shift+drag adjusts background opacity in 5% steps (0%..95%)
      const deltaAlpha = Math.round(((dx - dy) / 220) * 20) / 20;
      const nextAlpha = Math.round(Math.max(0, Math.min(0.95, dragStart.bgAlpha + deltaAlpha)) * 100) / 100;
      if (subLayout[slot].bgAlpha !== nextAlpha) {
        subLayout[slot] = { ...subLayout[slot], bgAlpha: nextAlpha };
        showToast(`Sub ${slot === 'primary' ? '1' : '2'} bg: ${Math.round(nextAlpha * 100)}%`);
      }
    } else if (dragMode === 'scale' || e.shiftKey) {
      // Shift+drag scales in snapped steps (right or up enlarges, left or down shrinks)
      const deltaSteps = Math.round((dx - dy) / 28);
      const nextIdx = Math.max(0, Math.min(SCALE_STEPS.length - 1, dragStart.scaleIdx + deltaSteps));
      const nextScale = SCALE_STEPS[nextIdx];
      if (subLayout[slot].scale !== nextScale) {
        subLayout[slot] = { ...subLayout[slot], scale: nextScale };
        showToast(`Sub ${slot === 'primary' ? '1' : '2'}: ${nextScale}×`);
      }
    } else {
      const nx = Math.max(8, Math.min(92, dragStart.x + (dx / dragStart.stageW) * 100));
      const ny = Math.max(8, Math.min(94, dragStart.y + (dy / dragStart.stageH) * 100));
      subLayout[slot] = { ...subLayout[slot], x: Math.round(nx * 10) / 10, y: Math.round(ny * 10) / 10 };
    }
  }

  function endSubDrag(e: PointerEvent, slot: 'primary' | 'secondary') {
    if (draggingSub !== slot) return;
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    draggingSub = null;
    persistSubLayout();
  }

  function applySubtitle(subKey: string, persistDefault = false) {
    selectedSubKey = subKey;
    if (subKey && secondarySubKey === subKey) {
      secondarySubKey = '';
      if (active && typeof localStorage !== 'undefined') localStorage.removeItem(secondarySubStorageKey(active.mp4Key));
    }
    if (!subKey) {
      secondarySubKey = '';
    }
    if (subKey) lastSubKey = subKey;
    if (persistDefault && active && typeof localStorage !== 'undefined') {
      if (subKey) localStorage.setItem(defaultSubStorageKey(active.mp4Key), subKey);
      else {
        localStorage.removeItem(defaultSubStorageKey(active.mp4Key));
        localStorage.removeItem(secondarySubStorageKey(active.mp4Key));
      }
    }
    applyTrackModes();
    const label = active?.subtitles.find((s) => s.key === subKey)?.label ?? 'Off';
    showToast(`Subtitles: ${label}`);
  }

  function toggleSecondarySubtitle(subKey: string) {
    if (!active) return;
    if (secondarySubKey === subKey) {
      secondarySubKey = '';
      if (typeof localStorage !== 'undefined') localStorage.removeItem(secondarySubStorageKey(active.mp4Key));
      applyTrackModes();
      showToast('2nd subtitle: Off');
      return;
    }
    // If user clicks +2 on the current primary, swap it cleanly
    if (selectedSubKey === subKey) {
      const prevSec = secondarySubKey;
      secondarySubKey = subKey;
      selectedSubKey = prevSec;
    } else {
      secondarySubKey = subKey;
    }
    lastSecondarySubKey = secondarySubKey;
    if (typeof localStorage !== 'undefined') {
      if (secondarySubKey) localStorage.setItem(secondarySubStorageKey(active.mp4Key), secondarySubKey);
      if (selectedSubKey) localStorage.setItem(defaultSubStorageKey(active.mp4Key), selectedSubKey);
    }
    applyTrackModes();
    const label = active.subtitles.find((s) => s.key === subKey)?.label ?? '';
    showToast(`2nd subtitle: ${label}`);
  }

  function swapSubtitles() {
    if (!active || !selectedSubKey || !secondarySubKey) return;
    const tmp = selectedSubKey;
    selectedSubKey = secondarySubKey;
    secondarySubKey = tmp;
    lastSubKey = selectedSubKey;
    lastSecondarySubKey = secondarySubKey;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(defaultSubStorageKey(active.mp4Key), selectedSubKey);
      localStorage.setItem(secondarySubStorageKey(active.mp4Key), secondarySubKey);
    }
    applyTrackModes();
    showToast('Swapped subtitles 1 ⇅ 2');
  }

  function seekBy(deltaSec: number) {
    if (!videoEl) return;
    const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : Infinity;
    videoEl.currentTime = Math.max(0, Math.min(dur, videoEl.currentTime + deltaSec));
    syncAltAudio();
    showToast(deltaSec > 0 ? `+${deltaSec}s` : `${deltaSec}s`);
  }

  function adjustSpeed(delta: number) {
    if (!videoEl) return;
    const next = Math.round(Math.max(0.25, Math.min(3, playbackRate + delta)) * 100) / 100;
    playbackRate = next;
    videoEl.playbackRate = next;
    if (altAudioEl) altAudioEl.playbackRate = next;
    showToast(`Speed: ${next.toFixed(2).replace(/\.00$/, '')}×`);
  }

  function cycleAudio() {
    if (audioTracks.length <= 1) {
      showToast(audioTracks[0] ? `Audio: ${audioTracks[0].label}` : 'Single audio track');
      return;
    }
    applyAudioTrack((selectedAudioIdx + 1) % audioTracks.length);
  }

  function cycleSubtitles() {
    if (!active || active.subtitles.length === 0) {
      openMenu = 'sub';
      wakeControls();
      void searchSubtitlesDb();
      return;
    }
    const keys = ['', ...active.subtitles.map((s) => s.key)];
    const cur = keys.indexOf(selectedSubKey);
    const next = keys[(cur + 1) % keys.length];
    applySubtitle(next, Boolean(next));
  }

  function toggleSubtitlesOnOff() {
    if (!active || active.subtitles.length === 0) {
      showToast('No subtitles — press E to search DB');
      return;
    }
    if (selectedSubKey || secondarySubKey) {
      lastSubKey = selectedSubKey;
      lastSecondarySubKey = secondarySubKey;
      selectedSubKey = '';
      secondarySubKey = '';
      applyTrackModes();
      showToast('Subtitles: Off');
    } else {
      const target = (lastSubKey && active.subtitles.some((s) => s.key === lastSubKey))
        ? lastSubKey
        : active.subtitles[0].key;
      selectedSubKey = target;
      secondarySubKey = (lastSecondarySubKey && lastSecondarySubKey !== target && active.subtitles.some((s) => s.key === lastSecondarySubKey))
        ? lastSecondarySubKey
        : '';
      applyTrackModes();
      const p = active.subtitles.find((s) => s.key === selectedSubKey)?.lang.toUpperCase() ?? 'ON';
      const s = active.subtitles.find((sub) => sub.key === secondarySubKey)?.lang.toUpperCase();
      showToast(s ? `Subtitles: ${p} + ${s}` : `Subtitles: ${p}`);
    }
  }

  function applyAudioTrack(idx: number) {
    selectedAudioIdx = idx;
    const chosen = audioTracks[idx];
    if (chosen) showToast(`Audio: ${chosen.label}`);
    if (!videoEl) return;

    const nativeTracks = (videoEl as any).audioTracks as
      | { length: number; [i: number]: { enabled: boolean } }
      | undefined;
    if (nativeTracks && nativeTracks.length > 1 && idx < nativeTracks.length) {
      usingAltAudio = false;
      if (altAudioEl) altAudioEl.pause();
      videoEl.muted = false;
      for (let i = 0; i < nativeTracks.length; i += 1) {
        nativeTracks[i].enabled = i === idx;
      }
      return;
    }

    if (idx === 0) {
      usingAltAudio = false;
      if (altAudioEl) {
        altAudioEl.pause();
        altAudioEl.removeAttribute('src');
      }
      videoEl.muted = false;
      return;
    }

    if (!chosen || !altAudioEl) return;
    usingAltAudio = true;
    videoEl.muted = true;
    altAudioEl.src = chosen.fallbackUrl;
    altAudioEl.currentTime = videoEl.currentTime;
    if (!videoEl.paused) void altAudioEl.play().catch(() => {});
  }

  function syncAltAudio() {
    if (!usingAltAudio || !videoEl || !altAudioEl) return;
    if (Math.abs(altAudioEl.currentTime - videoEl.currentTime) > 0.25) {
      altAudioEl.currentTime = videoEl.currentTime;
    }
    if (videoEl.paused && !altAudioEl.paused) altAudioEl.pause();
    else if (!videoEl.paused && altAudioEl.paused) void altAudioEl.play().catch(() => {});
  }

  async function searchSubtitlesDb() {
    if (!active) return;
    subSearching = true;
    subNotice = '';
    subCandidates = [];
    try {
      const qs = new URLSearchParams({ title: active.title, langs: 'en,es,no,it,de,fr,ru' });
      if (active.year) qs.set('year', String(active.year));
      if (dbInfo?.imdbId) qs.set('imdbId', dbInfo.imdbId);
      const res = await fetch(`/api/av/movies/subtitles?${qs.toString()}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? 'Search failed');
      subCandidates = body.candidates ?? [];
      if (!subCandidates.length) subNotice = 'No subtitles found on OpenSubtitles.';
    } catch (err) {
      subNotice = err instanceof Error ? err.message : 'Subtitle search error';
    } finally {
      subSearching = false;
    }
  }

  async function installSubtitle(cand: SubCandidate) {
    if (!active) return;
    subInstalling = cand.fileId;
    subNotice = '';
    try {
      const res = await fetch('/api/av/movies/subtitles', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mp4Key: active.mp4Key,
          fileId: cand.fileId,
          lang: cand.lang,
          title: active.title,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? 'Download failed');
      const added: SubtitleTrack = body.subtitle;
      const nextSubs = [...active.subtitles.filter((s) => s.key !== added.key), added];
      active = { ...active, subtitles: nextSubs };
      movies = movies.map((m) => (m.id === active!.id ? { ...m, subtitles: nextSubs } : m));
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(defaultSubStorageKey(active.mp4Key), added.key);
      }
      setTimeout(() => applySubtitle(added.key, true), 150);
      openMenu = null;
    } catch (err) {
      subNotice = err instanceof Error ? err.message : 'Install failed';
    } finally {
      subInstalling = null;
    }
  }

  function toggleEpisodesMenu() {
    openMenu = openMenu === 'episodes' ? null : 'episodes';
    wakeControls();
  }

  function toggleAudioMenu() {
    openMenu = openMenu === 'audio' ? null : 'audio';
    wakeControls();
  }

  function toggleSubMenu() {
    const next = openMenu === 'sub' ? null : 'sub';
    openMenu = next;
    wakeControls();
    if (next === 'sub' && active && active.subtitles.length === 0 && !subCandidates.length && !subSearching) {
      void searchSubtitlesDb();
    }
  }

  function toggleInfo() {
    infoOpen = !infoOpen;
    if (infoOpen) openMenu = null;
    wakeControls();
  }

  function markIn() {
    if (!videoEl) return;
    captureIn = videoEl.currentTime;
    if (captureOut !== null && captureOut <= captureIn) captureOut = null;
    showToast(`In: ${fmtTime(captureIn)}`);
    wakeControls();
  }

  function markOut() {
    if (!videoEl) return;
    captureOut = videoEl.currentTime;
    if (captureIn === null || captureOut <= captureIn) {
      captureIn = Math.max(0, captureOut - 10);
    }
    showToast(`Out: ${fmtTime(captureOut)}`);
    wakeControls();
  }

  async function saveCapture() {
    if (!active || captureIn === null || captureOut === null || captureOut <= captureIn) return;
    savingCapture = true;
    try {
      const res = await fetch('/api/av/movies/captures', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mp4Key: active.mp4Key,
          startSec: captureIn,
          endSec: captureOut,
          label: captureLabel.trim() || `${fmtTime(captureIn)}–${fmtTime(captureOut)}`,
        }),
      });
      const body = await res.json();
      if (res.ok) {
        captures = body.captures ?? captures;
        captureIn = null;
        captureOut = null;
        captureLabel = '';
        showToast('Interval saved');
      }
    } finally {
      savingCapture = false;
    }
  }

  async function deleteCapture(id: string) {
    if (!active) return;
    const res = await fetch(`/api/av/movies/captures?key=${encodeURIComponent(active.mp4Key)}&id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const body = await res.json();
    if (res.ok) captures = body.captures ?? [];
  }

  function jumpToCapture(cap: CaptureInterval) {
    if (!videoEl) return;
    videoEl.currentTime = cap.startSec;
    void videoEl.play().catch(() => {});
    syncAltAudio();
    showToast(`${cap.label} (${fmtTime(cap.startSec)})`);
  }

  function onKeyDown(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement | null)?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (!active) {
      if (e.key === 'Escape' && searchOpen) {
        searchOpen = false;
      } else if (!typing && e.key === '/') {
        e.preventDefault();
        searchOpen = true;
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === '\\' || e.key === '|')) {
      e.preventDefault();
      toggleInfo();
      return;
    }
    if (typing) return;

    const k = e.key.toLowerCase();
    if (e.code === 'Space') {
      e.preventDefault();
      if (videoEl) {
        if (videoEl.paused) void videoEl.play().catch(() => {});
        else videoEl.pause();
        wakeControls();
      }
      return;
    }
    if (!e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && /^[0-9]$/.test(e.key)) {
      if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        e.preventDefault();
        videoEl.currentTime = (Number(e.key) / 10) * videoEl.duration;
        wakeControls();
      }
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekBy(e.shiftKey ? -60 : -10);
      wakeControls();
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekBy(e.shiftKey ? 60 : 10);
      wakeControls();
      return;
    }
    if (e.key === 'Escape') {
      if (openMenu) openMenu = null;
      else if (infoOpen) infoOpen = false;
      else if (!document.fullscreenElement) closeMovie();
    } else if (k === 'f') {
      e.preventDefault();
      toggleFullscreen();
    } else if (k === 'l') {
      e.preventDefault();
      seekBy(10);
    } else if (k === 'k') {
      e.preventDefault();
      seekBy(-10);
    } else if (e.shiftKey && (e.key === '>' || e.key === '.')) {
      e.preventDefault();
      adjustSpeed(0.25);
    } else if (e.shiftKey && (e.key === '<' || e.key === ',')) {
      e.preventDefault();
      adjustSpeed(-0.25);
    } else if (k === 'c') {
      e.preventDefault();
      toggleSubtitlesOnOff();
    } else if (k === 'a') {
      e.preventDefault();
      cycleAudio();
    } else if (k === 's') {
      e.preventDefault();
      cycleSubtitles();
    } else if (k === 'e') {
      e.preventDefault();
      openMenu = 'sub';
      wakeControls();
      void searchSubtitlesDb();
    } else if (k === 'i') {
      e.preventDefault();
      toggleInfo();
    } else if (e.key === '[') {
      e.preventDefault();
      markIn();
    } else if (e.key === ']') {
      e.preventDefault();
      markOut();
    }
  }
</script>

<svelte:window onkeydown={onKeyDown} />

<svelte:head>
  <title>{active ? `${active.title} — Aby` : 'Aby — Cinema'}</title>
</svelte:head>

<main class="cinema-gallery">
  <div class="gallery-toolbar">
    <button
      type="button"
      class="ghost-trigger"
      onclick={() => (searchOpen = true)}
      title="Search films (YTS · Prowlarr · Bitmagnet · Knaben) — shortcut /"
      aria-label="Search films"
    >
      ⌕ Search films
    </button>
  </div>
  {#if loading}
    <p class="cinema-state">Loading…</p>
  {:else if errorMsg && !movies.length}
    <p class="cinema-state err">{errorMsg}</p>
  {:else if !movies.length}
    <p class="cinema-state">No films in aby/mov yet.</p>
  {:else}
    <div class="poster-grid">
      {#each catalogEntries as entry (entry.id)}
        <button type="button" class="poster-card" onclick={() => openCatalogEntry(entry)}>
          <div class="poster-frame">
            {#if entry.posterUrl}
              <img src={entry.posterUrl} alt={entry.title} loading="lazy" decoding="async" />
            {:else}
              <span class="poster-fallback">{entry.title}</span>
            {/if}
            {#if entry.kind === 'series'}
              <span class="ep-badge" title={`${entry.episodes.length} episodes`}>
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                  <path d="M2.5 4h11M2.5 8h7.5M2.5 12h5.5" />
                  <path d="M11 8.8l3.2 2-3.2 2V8.8z" fill="currentColor" stroke="none" />
                </svg>
                {entry.episodes.length}
              </span>
            {/if}
          </div>
          <div class="poster-meta">
            <strong>{entry.title}</strong>
            <small>
              {#if entry.kind === 'series'}
                {[entry.year, `${entry.episodes.length} ep`].filter(Boolean).join(' · ')}
              {:else}
                {[entry.director, entry.year].filter(Boolean).join(' · ')}
              {/if}
            </small>
          </div>
        </button>
      {/each}
    </div>
  {/if}
</main>

{#if active}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="theater"
    class:info-open={infoOpen}
    bind:this={stageEl}
    onmousemove={wakeControls}
    ontouchstart={wakeControls}
  >
    <div class="theater-stage" bind:this={stageVideoWrapEl}>
      <div class="theater-bar" class:hidden={!controlsVisible && !openMenu}>
        <button type="button" class="bar-btn" onclick={closeMovie} aria-label="Back to gallery" title="Gallery (Esc)">
          ←
        </button>
        <span class="bar-title">
          {active.title}{#if active.year} <small>{active.year}</small>{/if}
        </span>

        <div class="bar-controls">
          {#if activeSeries && activeSeries.episodes.length > 1}
            {@const curEp = activeSeries.episodes.find((e) => e.movie.id === active?.id)?.code ?? ''}
            <div class="menu-wrap">
              <button
                type="button"
                class="bar-btn ep-btn"
                class:active={openMenu === 'episodes'}
                onclick={toggleEpisodesMenu}
                title="Episodes"
                aria-label="Episodes"
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                  <path d="M2.5 4h11M2.5 8h7.5M2.5 12h5.5" />
                  <path d="M11 8.8l3.2 2-3.2 2V8.8z" fill="currentColor" stroke="none" />
                </svg>
                {#if curEp}<small>{curEp}</small>{/if}
              </button>
              {#if openMenu === 'episodes'}
                <div class="popover ep-pop">
                  <div class="pop-head">
                    <span>{activeSeries.title}</span>
                    <small>{activeSeries.episodes.length} ep</small>
                  </div>
                  {#each activeSeries.episodes as ep (ep.movie.id)}
                    <button
                      type="button"
                      class="pop-item"
                      class:selected={active?.id === ep.movie.id}
                      onclick={() => { openMenu = null; void openMovie(ep.movie, activeSeries); }}
                    >
                      <span>{ep.code}</span>
                      <small>{ep.movie.subtitles.map((s) => s.lang.toUpperCase()).slice(0, 3).join(' · ')}</small>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}

          <div class="menu-wrap">
            <button
              type="button"
              class="bar-btn"
              class:active={openMenu === 'audio'}
              onclick={toggleAudioMenu}
              title="Audio track (A)"
              aria-label="Audio track"
            >
              A{#if audioTracks[selectedAudioIdx]} <small>{audioTracks[selectedAudioIdx].lang.toUpperCase()}</small>{/if}
            </button>
            {#if openMenu === 'audio'}
              <div class="popover">
                <div class="pop-head">Audio</div>
                {#if audioTracks.length === 0}
                  <div class="pop-empty">Default track</div>
                {:else}
                  {#each audioTracks as track (track.audioIndex)}
                    <button
                      type="button"
                      class="pop-item"
                      class:selected={selectedAudioIdx === track.audioIndex}
                      onclick={() => { applyAudioTrack(track.audioIndex); openMenu = null; }}
                    >
                      <span>{track.label}</span>
                      <small>{track.lang.toUpperCase()}</small>
                    </button>
                  {/each}
                {/if}
              </div>
            {/if}
          </div>

          <div class="menu-wrap">
            <button
              type="button"
              class="bar-btn"
              class:active={openMenu === 'sub'}
              onclick={toggleSubMenu}
              title="Subtitles (S) — supports dual languages"
              aria-label="Subtitles"
            >
              S{#if selectedSubKey || secondarySubKey}
                <small>
                  {[
                    active.subtitles.find((s) => s.key === selectedSubKey)?.lang.toUpperCase(),
                    active.subtitles.find((s) => s.key === secondarySubKey)?.lang.toUpperCase(),
                  ].filter(Boolean).join('+')}
                </small>
              {/if}
            </button>
            {#if openMenu === 'sub'}
              <div class="popover sub-pop">
                <div class="pop-head">
                  <span>Subtitles</span>
                  <div class="pop-head-actions">
                    {#if selectedSubKey && secondarySubKey}
                      <button type="button" class="pop-action" onclick={swapSubtitles} title="Swap primary & secondary">
                        ⇅
                      </button>
                    {/if}
                    <button type="button" class="pop-action" onclick={resetSubLayout} title="Reset subtitle positions & sizes">
                      Reset
                    </button>
                    <button type="button" class="pop-action" onclick={searchSubtitlesDb} disabled={subSearching}>
                      {subSearching ? 'Searching…' : 'Search DB'}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  class="pop-item"
                  class:selected={!selectedSubKey && !secondarySubKey}
                  onclick={() => { applySubtitle('', true); openMenu = null; }}
                >
                  <span>Off</span>
                </button>
                {#each active.subtitles as sub (sub.key)}
                  <div class="sub-row" class:selected={selectedSubKey === sub.key} class:secondary={secondarySubKey === sub.key}>
                    <button
                      type="button"
                      class="sub-primary-btn"
                      onclick={() => applySubtitle(sub.key, true)}
                    >
                      <span class="truncate">{sub.label}</span>
                      <small>{sub.lang.toUpperCase()}</small>
                      {#if selectedSubKey === sub.key}<span class="slot-badge primary">1</span>{/if}
                    </button>
                    <button
                      type="button"
                      class="sub-sec-btn"
                      class:active={secondarySubKey === sub.key}
                      onclick={() => toggleSecondarySubtitle(sub.key)}
                      title="Toggle as 2nd subtitle (top)"
                      aria-label={`Toggle ${sub.label} as second subtitle`}
                    >
                      {secondarySubKey === sub.key ? '2' : '+2'}
                    </button>
                  </div>
                {/each}

                {#if subNotice}
                  <div class="pop-empty">{subNotice}</div>
                {/if}
                {#if selectedSubKey || secondarySubKey}
                  <div class="sub-size-bar">
                    {#if selectedSubKey}
                      <div class="size-grp">
                        <span class="dot p">1</span>
                        <button type="button" onclick={() => stepSubScale('primary', -1)} aria-label="Smaller primary">−</button>
                        <small>{subLayout.primary.scale}×</small>
                        <button type="button" onclick={() => stepSubScale('primary', 1)} aria-label="Larger primary">+</button>
                      </div>
                    {/if}
                    {#if secondarySubKey}
                      <div class="size-grp">
                        <span class="dot s">2</span>
                        <button type="button" onclick={() => stepSubScale('secondary', -1)} aria-label="Smaller secondary">−</button>
                        <small>{subLayout.secondary.scale}×</small>
                        <button type="button" onclick={() => stepSubScale('secondary', 1)} aria-label="Larger secondary">+</button>
                      </div>
                    {/if}
                  </div>
                  <div class="sub-hint">Drag: move · Shift+drag: size · Alt+Shift+drag: bg opacity</div>
                {/if}
                {#if subCandidates.length > 0}
                  <div class="pop-divider">OpenSubtitles</div>
                  {#each subCandidates as cand (cand.fileId)}
                    <button
                      type="button"
                      class="pop-item"
                      disabled={subInstalling === cand.fileId}
                      onclick={() => installSubtitle(cand)}
                    >
                      <span class="truncate">{cand.release}</span>
                      <small>{subInstalling === cand.fileId ? '…' : cand.lang.toUpperCase()}</small>
                    </button>
                  {/each}
                {/if}
              </div>
            {/if}
          </div>

          <button type="button" class="bar-btn" onclick={markIn} title="Mark interval In ([)">
            [{#if captureIn !== null} <small>{fmtTime(captureIn)}</small>{/if}
          </button>
          <button type="button" class="bar-btn" onclick={markOut} title="Mark interval Out (])">
            ]{#if captureOut !== null} <small>{fmtTime(captureOut)}</small>{/if}
          </button>
          {#if captureIn !== null && captureOut !== null && captureOut > captureIn}
            <button type="button" class="bar-btn accent" onclick={saveCapture} disabled={savingCapture} title="Save clip interval">
              {savingCapture ? '…' : 'Save'}
            </button>
          {/if}

          <button
            type="button"
            class="bar-btn"
            class:active={infoOpen}
            onclick={toggleInfo}
            title="Film info & clips (I or ⌘⇧\)"
            aria-label="Info sidebar"
          >
            I
          </button>

          <button type="button" class="bar-btn" onclick={toggleFullscreen} aria-label="Fullscreen" title="Fullscreen (F)">
            ⛶
          </button>
        </div>
      </div>

      {#if toastText}
        <div class="toast">{toastText}</div>
      {/if}

      {#if loadingPlay}
        <div class="theater-loading">Loading…</div>
      {:else if videoUrl}
        {#key videoUrl}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          bind:this={videoEl}
          class="theater-video"
          src={videoUrl}
          autoplay
          playsinline
          preload="metadata"
          ondblclick={toggleFullscreen}
          onloadedmetadata={handleLoadedMetadata}
          onerror={handleVideoError}
          onended={playNextEpisode}
          onplay={syncAltAudio}
          onpause={syncAltAudio}
          onseeked={() => { syncAltAudio(); syncSubtitleCues(); }}
          ontimeupdate={() => { syncAltAudio(); syncSubtitleCues(); }}
          onwebkitbeginfullscreen={() => { nativeIosFs = true; applyTrackModes(); }}
          onwebkitendfullscreen={() => { nativeIosFs = false; applyTrackModes(); }}
        >
          {#each mountedTracksFor === videoUrl ? active.subtitles : [] as sub (sub.key)}
            <track
              kind="subtitles"
              src={sub.url}
              srclang={sub.lang}
              label={sub.label}
            />
          {/each}
        </video>
        {/key}
        {#if !nativeIosFs && secondaryCueText}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="sub-box secondary"
            class:dragging={draggingSub === 'secondary'}
            style={`left:${subLayout.secondary.x}%;top:${subLayout.secondary.y}%;font-size:calc(clamp(14px, 1.9vw, 21px) * ${subLayout.secondary.scale});background:rgba(8,9,8,${subLayout.secondary.bgAlpha});`}
            onpointerdown={(e) => startSubDrag(e, 'secondary')}
            onpointermove={(e) => moveSubDrag(e, 'secondary')}
            onpointerup={(e) => endSubDrag(e, 'secondary')}
            onpointercancel={(e) => endSubDrag(e, 'secondary')}
            title="Drag: move · Shift+drag: size · Alt+Shift+drag: bg opacity"
          >
            {secondaryCueText}
          </div>
        {/if}
        {#if !nativeIosFs && primaryCueText}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="sub-box primary"
            class:dragging={draggingSub === 'primary'}
            style={`left:${subLayout.primary.x}%;top:${subLayout.primary.y}%;font-size:calc(clamp(15px, 2.2vw, 24px) * ${subLayout.primary.scale});background:rgba(8,9,8,${subLayout.primary.bgAlpha});`}
            onpointerdown={(e) => startSubDrag(e, 'primary')}
            onpointermove={(e) => moveSubDrag(e, 'primary')}
            onpointerup={(e) => endSubDrag(e, 'primary')}
            onpointercancel={(e) => endSubDrag(e, 'primary')}
            title="Drag: move · Shift+drag: size · Alt+Shift+drag: bg opacity"
          >
            {primaryCueText}
          </div>
        {/if}
        <audio bind:this={altAudioEl} preload="none"></audio>
      {/if}
    </div>

    {#if infoOpen}
      <aside class="info-sidebar">
        <div class="info-head">
          <strong>{dbInfo?.title || active.title}</strong>
          <button type="button" class="info-close" onclick={() => (infoOpen = false)} aria-label="Close">×</button>
        </div>

        {#if infoLoading}
          <p class="info-muted">Loading metadata…</p>
        {:else if dbInfo}
          {#if dbInfo.originalTitle && dbInfo.originalTitle !== dbInfo.title}
            <p class="info-orig">{dbInfo.originalTitle}</p>
          {/if}
          <div class="info-chips">
            {#if dbInfo.year}<span>{dbInfo.year}</span>{/if}
            {#if dbInfo.runtimeMin}<span>{dbInfo.runtimeMin} min</span>{/if}
            {#if dbInfo.voteAverage}<span>★ {dbInfo.voteAverage}</span>{/if}
            {#each dbInfo.genres as g}<span>{g}</span>{/each}
          </div>
          {#if dbInfo.tagline}<p class="info-tagline">“{dbInfo.tagline}”</p>{/if}
          {#if dbInfo.overview}<p class="info-overview">{dbInfo.overview}</p>{/if}

          <dl class="info-credits">
            {#if dbInfo.directors.length}<dt>Director</dt><dd>{dbInfo.directors.join(', ')}</dd>{/if}
            {#if dbInfo.writers.length}<dt>Writing</dt><dd>{dbInfo.writers.join(', ')}</dd>{/if}
            {#if dbInfo.composers.length}<dt>Music</dt><dd>{dbInfo.composers.join(', ')}</dd>{/if}
            {#if dbInfo.cinematography.length}<dt>Camera</dt><dd>{dbInfo.cinematography.join(', ')}</dd>{/if}
            {#if dbInfo.countries.length}<dt>Country</dt><dd>{dbInfo.countries.join(', ')}</dd>{/if}
          </dl>

          {#if dbInfo.cast.length}
            <div class="info-section">
              <h3>Cast</h3>
              <ul class="cast-list">
                {#each dbInfo.cast as c}
                  <li>
                    <span>{c.name}</span>
                    {#if c.character}<small>{c.character}</small>{/if}
                  </li>
                {/each}
              </ul>
            </div>
          {/if}

          {#if dbInfo.imdbId}
            <a class="info-link" href={`https://www.imdb.com/title/${dbInfo.imdbId}/`} target="_blank" rel="noreferrer">
              IMDb ↗
            </a>
          {/if}
        {:else}
          <p class="info-muted">No database match found for “{active.title}”.</p>
        {/if}

        <div class="info-section">
          <h3>Captured intervals</h3>
          {#if captureIn !== null && captureOut !== null && captureOut > captureIn}
            <div class="cap-form">
              <input type="text" bind:value={captureLabel} placeholder="Clip note…" />
              <button type="button" onclick={saveCapture} disabled={savingCapture}>
                Save {fmtTime(captureIn)}–{fmtTime(captureOut)}
              </button>
            </div>
          {/if}
          {#if captures.length === 0}
            <p class="info-muted">Press <code>[</code> and <code>]</code> while watching to mark a clip interval.</p>
          {:else}
            <ul class="cap-list">
              {#each captures as cap (cap.id)}
                <li>
                  <button type="button" class="cap-jump" onclick={() => jumpToCapture(cap)}>
                    <strong>{cap.label}</strong>
                    <small>{fmtTime(cap.startSec)} – {fmtTime(cap.endSec)}</small>
                  </button>
                  <button type="button" class="cap-del" onclick={() => deleteCapture(cap.id)} aria-label="Delete clip">×</button>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      </aside>
    {/if}
  </div>
{/if}

{#if searchOpen}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="ghost-backdrop" onclick={(e) => { if (e.target === e.currentTarget) searchOpen = false; }}>
    <div class="ghost-modal" role="dialog" aria-modal="true" aria-label="Cinema torrent search">
      <form class="ghost-head" onsubmit={runCinemaSearch}>
        <input
          type="search"
          bind:value={searchQuery}
          placeholder="Search cinema (YTS · Prowlarr · Bitmagnet · Knaben)…"
          autofocus
        />
        <button type="submit" disabled={searchLoading}>{searchLoading ? '…' : 'Search'}</button>
        <button type="button" class="ghost-close" onclick={() => (searchOpen = false)} aria-label="Close">×</button>
      </form>

      <div class="ghost-subbar">
        <div class="ghost-pills">
          {#each (['all', 'yts', 'prowlarr', 'bitmagnet', 'knaben'] as const) as src}
            <button
              type="button"
              class:active={searchSourceFilter === src}
              onclick={() => (searchSourceFilter = src)}
            >
              {src === 'all' ? `All (${searchHits.length})` : `${src.toUpperCase()} (${searchSources[src] ?? 0})`}
            </button>
          {/each}
        </div>
        <button
          type="button"
          class="ghost-sort"
          onclick={() => (searchSort = searchSort === 'seeds' ? 'year' : searchSort === 'year' ? 'size' : 'seeds')}
        >
          Sort: {searchSort === 'seeds' ? 'Seeds ↓' : searchSort === 'year' ? 'Year ↓' : 'Size ↓'}
        </button>
      </div>

      <div class="ghost-results">
        {#if searchError}
          <p class="ghost-msg err">{searchError}</p>
        {:else if searchLoading}
          <p class="ghost-msg">Querying YTS, Prowlarr, Bitmagnet & Knaben…</p>
        {:else if visibleSearchHits.length === 0}
          <p class="ghost-msg">Type a film title or director. Magnets open locally in your torrent client.</p>
        {:else}
          {#each visibleSearchHits as hit (hit.id)}
            <article class="ghost-row">
              {#if hit.posterUrl}
                <img class="ghost-thumb" src={hit.posterUrl} alt="" loading="lazy" />
              {/if}
              <div class="ghost-info">
                <strong>{hit.title}{#if hit.year} <small>{hit.year}</small>{/if}</strong>
                <div class="ghost-meta">
                  <span class="src-tag">{hit.indexer}</span>
                  {#if hit.quality}<span>{hit.quality}</span>{/if}
                  {#if hit.languages?.length}<span class="lang-tag">♪ {hit.languages.join(' · ')}</span>{/if}
                  <span>{fmtBytes(hit.sizeBytes)}</span>
                  <span class="seeds">▲ {hit.seeders}</span>
                </div>
              </div>
              <div class="ghost-actions">
                <a class="mag-btn" href={hit.magnetUrl}>Magnet ↗</a>
                <button type="button" class="copy-btn" onclick={() => copyMagnet(hit)}>
                  {copiedId === hit.id ? 'Copied' : 'Copy'}
                </button>
              </div>
            </article>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .gallery-toolbar {
    max-width: 1440px;
    margin: 0 auto 18px;
    display: flex;
    justify-content: flex-end;
  }

  .ghost-trigger {
    height: 30px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.04);
    color: #b8b6b0;
    font: 11px ui-monospace, monospace;
    cursor: pointer;
  }

  .ghost-trigger:hover {
    border-color: rgba(255, 255, 255, 0.36);
    color: #f0eee9;
  }

  .ghost-backdrop {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgba(0, 0, 0, 0.72);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: min(8vh, 64px) 16px 24px;
  }

  .ghost-modal {
    width: min(820px, 100%);
    max-height: 82svh;
    display: flex;
    flex-direction: column;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: #101110;
    color: #e8e6e1;
    overflow: hidden;
  }

  .ghost-head {
    display: flex;
    gap: 8px;
    padding: 12px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .ghost-head input {
    flex: 1;
    height: 34px;
    padding: 0 12px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: #181a18;
    color: #f3f1ec;
    font-size: 13px;
    outline: none;
  }

  .ghost-head button {
    height: 34px;
    padding: 0 14px;
    border-radius: 6px;
    border: 0;
    background: #e8e6e1;
    color: #0a0b0a;
    font: 11px ui-monospace, monospace;
    cursor: pointer;
  }

  .ghost-head .ghost-close {
    width: 34px;
    padding: 0;
    background: transparent;
    color: #9a9d96;
    font-size: 20px;
  }

  .ghost-subbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    flex-wrap: wrap;
  }

  .ghost-pills { display: flex; gap: 4px; flex-wrap: wrap; }
  .ghost-pills button, .ghost-sort {
    height: 24px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: transparent;
    color: #9a9d96;
    font: 10px ui-monospace, monospace;
    cursor: pointer;
  }
  .ghost-pills button.active {
    background: #e8e6e1;
    color: #0a0b0a;
    border-color: #e8e6e1;
  }

  .ghost-results {
    flex: 1;
    overflow-y: auto;
    padding: 8px 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .ghost-msg { margin: 28px auto; font: 12px ui-monospace, monospace; color: #82857f; }
  .ghost-msg.err { color: #ff8e78; }

  .ghost-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.06);
    background: rgba(255, 255, 255, 0.02);
  }

  .ghost-thumb {
    width: 34px;
    height: 50px;
    object-fit: cover;
    border-radius: 4px;
    flex-shrink: 0;
  }

  .ghost-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .ghost-info strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ghost-info strong small { color: #8f928c; font-weight: 400; margin-left: 4px; }

  .ghost-meta { display: flex; gap: 8px; flex-wrap: wrap; font: 10px ui-monospace, monospace; color: #92958e; }
  .src-tag { color: #d6d4ce; }
  .lang-tag { color: #d9c38c; }
  .seeds { color: #8bd49c; }

  .ghost-actions { display: flex; gap: 6px; flex-shrink: 0; }
  .mag-btn, .copy-btn {
    display: inline-flex;
    align-items: center;
    height: 28px;
    padding: 0 10px;
    border-radius: 5px;
    font: 11px ui-monospace, monospace;
    text-decoration: none;
    cursor: pointer;
  }
  .mag-btn { background: #e8e6e1; color: #0a0b0a; border: 0; }
  .copy-btn { background: transparent; color: #d0cec8; border: 1px solid rgba(255, 255, 255, 0.16); }
  .copy-btn:hover { border-color: rgba(255, 255, 255, 0.4); }

  .cinema-gallery {
    min-height: calc(100svh - 64px);
    padding: 28px clamp(16px, 4vw, 48px) 64px;
    background: #0a0b0a;
    color: #e8e6e1;
  }

  .cinema-state {
    margin: 48px auto;
    text-align: center;
    font: 12px ui-monospace, monospace;
    color: #7c7e7a;
  }

  .cinema-state.err { color: #ff8e78; }

  .poster-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: 24px 18px;
    max-width: 1440px;
    margin: 0 auto;
  }

  .poster-card {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .poster-frame {
    position: relative;
    width: 100%;
    aspect-ratio: 2 / 3;
    overflow: hidden;
    border-radius: 6px;
    background: #141614;
    border: 1px solid rgba(255, 255, 255, 0.06);
    transition: transform 0.2s ease, border-color 0.2s ease;
  }

  .poster-card:hover .poster-frame {
    transform: translateY(-3px);
    border-color: rgba(255, 255, 255, 0.22);
  }

  .poster-frame img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .poster-fallback {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    padding: 16px;
    text-align: center;
    font-size: 13px;
    color: #8c8f88;
  }

  .poster-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0 2px;
  }

  .poster-meta strong { font-size: 13px; font-weight: 500; line-height: 1.3; color: #eceae4; }
  .poster-meta small { font-size: 11px; color: #7d807a; }

  .theater {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: #000;
    display: flex;
  }

  .theater-stage {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .theater-video {
    width: 100%;
    height: 100%;
    max-height: 100svh;
    object-fit: contain;
    background: #000;
  }

  .theater-loading { font: 12px ui-monospace, monospace; color: #8a8d86; }

  .theater-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 18px;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0.8), rgba(0, 0, 0, 0));
    transition: opacity 0.25s ease;
  }

  .theater-bar.hidden { opacity: 0; pointer-events: none; }

  .bar-title {
    font-size: 14px;
    font-weight: 500;
    color: #f3f1ec;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .bar-title small { color: #9a9d96; font-weight: 400; margin-left: 4px; }

  .bar-controls {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .bar-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(15, 16, 15, 0.74);
    backdrop-filter: blur(8px);
    color: #f0eee9;
    font: 11px ui-monospace, monospace;
    cursor: pointer;
  }

  .bar-btn small { opacity: 0.72; font-size: 10px; }
  .bar-btn:hover, .bar-btn.active { border-color: rgba(255, 255, 255, 0.45); background: rgba(34, 36, 33, 0.88); }
  .bar-btn.accent { background: #e8e6e1; color: #0a0b0a; border-color: #e8e6e1; }

  .menu-wrap { position: relative; }

  .popover {
    position: absolute;
    top: 38px;
    right: 0;
    width: 220px;
    max-height: 60svh;
    overflow-y: auto;
    padding: 6px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(14, 15, 14, 0.96);
    backdrop-filter: blur(12px);
    display: flex;
    flex-direction: column;
    gap: 2px;
    z-index: 30;
  }

  .sub-pop { width: min(310px, 88vw); }
  .ep-pop { width: 220px; }
  .ep-btn { display: inline-flex; align-items: center; gap: 5px; }

  .ep-badge {
    position: absolute;
    top: 8px;
    right: 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 7px;
    border-radius: 999px;
    background: rgba(10, 11, 10, 0.82);
    backdrop-filter: blur(6px);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #f2f1ec;
    font: 500 10.5px ui-monospace, monospace;
    line-height: 1;
  }
  .pop-head-actions { display: flex; align-items: center; gap: 5px; }

  .sub-row {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 5px;
    padding: 2px;
  }
  .sub-row.selected { background: rgba(255, 255, 255, 0.14); }
  .sub-row.secondary { background: rgba(245, 216, 122, 0.12); }

  .sub-primary-btn {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: #e8e6e1;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .sub-primary-btn:hover { background: rgba(255, 255, 255, 0.06); }
  .sub-primary-btn small { font: 10px ui-monospace, monospace; color: #9a9d96; flex-shrink: 0; margin-left: auto; }

  .slot-badge.primary {
    padding: 1px 5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.22);
    color: #fff;
    font: 600 9.5px ui-monospace, monospace;
    flex-shrink: 0;
  }

  .sub-sec-btn {
    flex-shrink: 0;
    min-width: 34px;
    height: 28px;
    padding: 0 7px;
    border-radius: 4px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: transparent;
    color: #a8aba4;
    font: 10px ui-monospace, monospace;
    cursor: pointer;
  }
  .sub-sec-btn:hover { border-color: rgba(245, 216, 122, 0.55); color: #f5d87a; }
  .sub-sec-btn.active {
    border-color: rgba(245, 216, 122, 0.75);
    background: rgba(245, 216, 122, 0.22);
    color: #f5d87a;
    font-weight: 600;
  }

  .sub-box {
    position: absolute;
    transform: translate(-50%, -50%);
    max-width: min(88%, 960px);
    padding: 5px 14px;
    border-radius: 6px;
    background: rgba(8, 9, 8, 0.78);
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.92);
    white-space: pre-line;
    text-align: center;
    line-height: 1.32;
    z-index: 19;
    cursor: grab;
    user-select: none;
    touch-action: none;
    transition: box-shadow 0.12s ease;
  }

  .sub-box:hover {
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25);
  }

  .sub-box.dragging {
    cursor: grabbing;
    box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.55);
  }

  .sub-box.primary {
    color: #ffffff;
    font-weight: 500;
  }

  .sub-box.secondary {
    color: #ffd666;
    font-weight: 450;
  }

  .sub-size-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
    padding: 6px 6px 2px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
  }

  .size-grp {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .size-grp .dot {
    width: 16px;
    height: 16px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font: 600 9.5px ui-monospace, monospace;
  }
  .size-grp .dot.p { background: rgba(255, 255, 255, 0.22); color: #fff; }
  .size-grp .dot.s { background: rgba(255, 214, 102, 0.24); color: #ffd666; }

  .size-grp button {
    width: 22px;
    height: 22px;
    border-radius: 4px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: transparent;
    color: #e8e6e1;
    font: 12px ui-monospace, monospace;
    cursor: pointer;
  }
  .size-grp small {
    min-width: 32px;
    text-align: center;
    font: 10px ui-monospace, monospace;
    color: #9a9d96;
  }

  .sub-hint {
    padding: 2px 6px 4px;
    font: 9.5px ui-monospace, monospace;
    color: #787b75;
  }

  .pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 8px 6px;
    font: 10px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #8b8e87;
  }

  .pop-action {
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: transparent;
    color: #e8e6e1;
    border-radius: 4px;
    padding: 2px 7px;
    font: 10px ui-monospace, monospace;
    cursor: pointer;
  }

  .pop-divider {
    margin-top: 6px;
    padding: 6px 8px 3px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    font: 10px ui-monospace, monospace;
    text-transform: uppercase;
    color: #7c7f79;
  }

  .pop-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 7px 9px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: #e8e6e1;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }

  .pop-item:hover { background: rgba(255, 255, 255, 0.08); }
  .pop-item.selected { background: rgba(255, 255, 255, 0.16); font-weight: 500; }
  .pop-item small { font: 10px ui-monospace, monospace; color: #9a9d96; flex-shrink: 0; }
  .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pop-empty { padding: 8px; font-size: 11px; color: #8c8f88; }

  .toast {
    position: absolute;
    bottom: 72px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 25;
    padding: 6px 14px;
    border-radius: 999px;
    background: rgba(12, 13, 12, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.15);
    color: #f3f1ec;
    font: 12px ui-monospace, monospace;
    pointer-events: none;
  }

  .info-sidebar {
    width: min(360px, 90vw);
    height: 100%;
    overflow-y: auto;
    padding: 18px 20px 32px;
    background: #101110;
    border-left: 1px solid rgba(255, 255, 255, 0.08);
    color: #e8e6e1;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .info-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }

  .info-head strong { font-size: 16px; font-weight: 600; line-height: 1.25; }
  .info-close { border: 0; background: transparent; color: #9a9d96; font-size: 20px; line-height: 1; cursor: pointer; }
  .info-orig { margin: -8px 0 0; font-size: 12px; color: #8c8f88; font-style: italic; }

  .info-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .info-chips span {
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.07);
    font: 11px ui-monospace, monospace;
    color: #c8c6c0;
  }

  .info-tagline { margin: 0; font-size: 12px; font-style: italic; color: #b5b3ac; }
  .info-overview { margin: 0; font-size: 13px; line-height: 1.55; color: #d6d4ce; }
  .info-muted { margin: 0; font-size: 12px; color: #82857f; }

  .info-credits {
    margin: 0;
    display: grid;
    grid-template-columns: 78px 1fr;
    gap: 6px 10px;
    font-size: 12px;
  }

  .info-credits dt { color: #838680; }
  .info-credits dd { margin: 0; color: #e5e3dd; }

  .info-section {
    padding-top: 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .info-section h3 {
    margin: 0;
    font: 10px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #8b8e87;
  }

  .cast-list, .cap-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .cast-list li {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }

  .cast-list small { color: #858881; text-align: right; }

  .info-link {
    align-self: flex-start;
    font: 11px ui-monospace, monospace;
    color: #c9c7c1;
    text-decoration: none;
    border-bottom: 1px solid rgba(255, 255, 255, 0.2);
  }

  .cap-form { display: flex; gap: 6px; }
  .cap-form input {
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    border-radius: 5px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: #171817;
    color: #f0eee9;
    font-size: 12px;
  }
  .cap-form button {
    height: 30px;
    padding: 0 10px;
    border-radius: 5px;
    border: 0;
    background: #e8e6e1;
    color: #0a0b0a;
    font: 11px ui-monospace, monospace;
    cursor: pointer;
  }

  .cap-list li { display: flex; align-items: center; gap: 6px; }
  .cap-jump {
    flex: 1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 8px;
    border-radius: 5px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.03);
    color: #e8e6e1;
    font-size: 12px;
    cursor: pointer;
  }
  .cap-jump:hover { background: rgba(255, 255, 255, 0.08); }
  .cap-jump small { font: 10px ui-monospace, monospace; color: #9a9d96; }
  .cap-del { border: 0; background: transparent; color: #8c8f88; font-size: 16px; cursor: pointer; }
  .cap-del:hover { color: #ff8e78; }

  @media (orientation: portrait) and (max-width: 820px) {
    .theater { top: var(--site-header-height, 64px); }
    .theater-video { max-height: calc(100svh - var(--site-header-height, 64px)); }
  }

  @media (max-width: 640px) {
    .poster-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 12px; }
    .info-sidebar { position: absolute; right: 0; top: 0; bottom: 0; z-index: 35; }
  }
</style>
