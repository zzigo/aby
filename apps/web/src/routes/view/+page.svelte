<script lang="ts">
  import { onMount } from 'svelte';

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

  let movies = $state<MovieItem[]>([]);
  let loading = $state(true);
  let errorMsg = $state('');

  let active = $state<MovieItem | null>(null);
  let videoUrl = $state('');
  let audioTracks = $state<AudioTrack[]>([]);
  let selectedAudioIdx = $state(0);
  let selectedSubKey = $state('');
  let loadingPlay = $state(false);
  let controlsVisible = $state(true);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  let stageEl = $state<HTMLElement | null>(null);
  let videoEl = $state<HTMLVideoElement | null>(null);
  let altAudioEl = $state<HTMLAudioElement | null>(null);
  let usingAltAudio = $state(false);

  onMount(async () => {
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
    if (active) {
      hideTimer = setTimeout(() => {
        if (videoEl && !videoEl.paused) controlsVisible = false;
      }, 2800);
    }
  }

  async function openMovie(movie: MovieItem) {
    active = movie;
    videoUrl = '';
    audioTracks = [];
    selectedAudioIdx = 0;
    selectedSubKey = movie.subtitles[0]?.key ?? '';
    usingAltAudio = false;
    loadingPlay = true;
    wakeControls();

    try {
      const res = await fetch(`/api/av/movies/play?key=${encodeURIComponent(movie.mp4Key)}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? 'Could not start playback');
      videoUrl = body.videoUrl;
      audioTracks = body.audioTracks ?? [];
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Playback error';
      active = null;
    } finally {
      loadingPlay = false;
    }
  }

  function closeMovie() {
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
    videoUrl = '';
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

  function applySubtitle(subKey: string) {
    selectedSubKey = subKey;
    if (!videoEl) return;
    const tracks = videoEl.textTracks;
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      const match = active?.subtitles[i]?.key === subKey;
      track.mode = subKey && match ? 'showing' : 'hidden';
    }
  }

  function applyAudioTrack(idx: number) {
    selectedAudioIdx = idx;
    if (!videoEl) return;

    // 1. Native HTML5 audioTracks (Safari / iOS / iPadOS)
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

    // 2. Fallback synced audio element for Chrome / Firefox
    if (idx === 0) {
      usingAltAudio = false;
      if (altAudioEl) {
        altAudioEl.pause();
        altAudioEl.removeAttribute('src');
      }
      videoEl.muted = false;
      return;
    }

    const chosen = audioTracks[idx];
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

  function onKeyDown(e: KeyboardEvent) {
    if (!active) return;
    if (e.key === 'Escape' && !document.fullscreenElement) closeMovie();
    else if (e.key.toLowerCase() === 'f') toggleFullscreen();
  }
</script>

<svelte:window onkeydown={onKeyDown} />

<svelte:head>
  <title>{active ? `${active.title} — Aby` : 'Aby — Cinema'}</title>
</svelte:head>

<main class="cinema-gallery">
  {#if loading}
    <p class="cinema-state">Loading…</p>
  {:else if errorMsg && !movies.length}
    <p class="cinema-state err">{errorMsg}</p>
  {:else if !movies.length}
    <p class="cinema-state">No films in aby/mov yet.</p>
  {:else}
    <div class="poster-grid">
      {#each movies as movie (movie.id)}
        <button type="button" class="poster-card" onclick={() => openMovie(movie)}>
          <div class="poster-frame">
            {#if movie.posterUrl}
              <img src={movie.posterUrl} alt={movie.title} loading="lazy" decoding="async" />
            {:else}
              <span class="poster-fallback">{movie.title}</span>
            {/if}
          </div>
          <div class="poster-meta">
            <strong>{movie.title}</strong>
            <small>{[movie.director, movie.year].filter(Boolean).join(' · ')}</small>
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
    bind:this={stageEl}
    onmousemove={wakeControls}
    ontouchstart={wakeControls}
  >
    <div class="theater-bar" class:hidden={!controlsVisible}>
      <button type="button" class="bar-btn" onclick={closeMovie} aria-label="Back to gallery">
        ←
      </button>
      <span class="bar-title">
        {active.title}{#if active.year} <small>{active.year}</small>{/if}
      </span>

      <div class="bar-controls">
        {#if audioTracks.length > 1}
          <label class="pill" aria-label="Audio track">
            <span class="pill-icon" aria-hidden="true">♪</span>
            <select
              value={String(selectedAudioIdx)}
              onchange={(e) => applyAudioTrack(Number((e.currentTarget as HTMLSelectElement).value))}
            >
              {#each audioTracks as track (track.audioIndex)}
                <option value={String(track.audioIndex)}>{track.label}</option>
              {/each}
            </select>
          </label>
        {/if}

        {#if active.subtitles.length > 0}
          <label class="pill" aria-label="Subtitles">
            <span class="pill-icon" aria-hidden="true">CC</span>
            <select
              value={selectedSubKey}
              onchange={(e) => applySubtitle((e.currentTarget as HTMLSelectElement).value)}
            >
              <option value="">Off</option>
              {#each active.subtitles as sub (sub.key)}
                <option value={sub.key}>{sub.label}</option>
              {/each}
            </select>
          </label>
        {/if}

        <button type="button" class="bar-btn" onclick={toggleFullscreen} aria-label="Fullscreen" title="Fullscreen (F)">
          ⛶
        </button>
      </div>
    </div>

    {#if loadingPlay}
      <div class="theater-loading">Loading…</div>
    {:else if videoUrl}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        bind:this={videoEl}
        class="theater-video"
        src={videoUrl}
        controls
        autoplay
        playsinline
        crossorigin="anonymous"
        ondblclick={toggleFullscreen}
        onloadedmetadata={() => applySubtitle(selectedSubKey)}
        onplay={syncAltAudio}
        onpause={syncAltAudio}
        onseeked={syncAltAudio}
        ontimeupdate={syncAltAudio}
      >
        {#each active.subtitles as sub, i (sub.key)}
          <track
            kind="subtitles"
            src={sub.url}
            srclang={sub.lang}
            label={sub.label}
            default={i === 0}
          />
        {/each}
      </video>
      <audio bind:this={altAudioEl} preload="none"></audio>
    {/if}
  </div>
{/if}

<style>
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

  .cinema-state.err {
    color: #ff8e78;
  }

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

  .poster-meta strong {
    font-size: 13px;
    font-weight: 500;
    line-height: 1.3;
    color: #eceae4;
  }

  .poster-meta small {
    font-size: 11px;
    color: #7d807a;
  }

  .theater {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: #000;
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

  .theater-loading {
    font: 12px ui-monospace, monospace;
    color: #8a8d86;
  }

  .theater-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 18px;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0.78), rgba(0, 0, 0, 0));
    transition: opacity 0.25s ease;
  }

  .theater-bar.hidden {
    opacity: 0;
    pointer-events: none;
  }

  .bar-title {
    font-size: 14px;
    font-weight: 500;
    color: #f3f1ec;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .bar-title small {
    color: #9a9d96;
    font-weight: 400;
    margin-left: 4px;
  }

  .bar-controls {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .bar-btn,
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(15, 16, 15, 0.72);
    backdrop-filter: blur(8px);
    color: #f0eee9;
    font-size: 12px;
    cursor: pointer;
  }

  .bar-btn:hover,
  .pill:hover {
    border-color: rgba(255, 255, 255, 0.36);
  }

  .pill-icon {
    font: 10px ui-monospace, monospace;
    opacity: 0.7;
  }

  .pill select {
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 12px;
    outline: none;
    cursor: pointer;
  }

  .pill select option {
    background: #141514;
    color: #f0eee9;
  }

  @media (max-width: 640px) {
    .poster-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px 12px;
    }
    .bar-title {
      font-size: 13px;
    }
  }
</style>
