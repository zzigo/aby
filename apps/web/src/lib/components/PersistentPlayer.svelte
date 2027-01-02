<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import {
    advancePlayback,
    currentPlayback,
    currentPlaybackTimeMs,
    loadPlayback,
    playbackIsPlaying,
    playbackLoop,
    playbackMode,
    standbyPlayback
  } from '$lib/player';
  import { formatDuration } from '$lib/presentation';
  import { viewVideo } from '$lib/view-video';

  let audio = $state<HTMLAudioElement | null>(null);
  let progressBarElement = $state<HTMLElement | null>(null);

  let currentTimeMs = $state(0);
  let durationMs = $state(0);
  let isPlaying = $state(false);
  let isDragging = $state(false);
  let rafId = 0;
  let anchorMediaMs = 0;
  let anchorPerfMs = 0;

  // On VIEW, while a movie is open in the theater, this bar becomes the video control bar.
  const videoMode = $derived(page.url.pathname.startsWith('/view') && $viewVideo !== null);
  const videoTarget = $derived(videoMode ? $viewVideo : null);
  let videoTimeMs = $state(0);
  let videoDurationMs = $state(0);
  let videoPlaying = $state(false);
  let videoDragging = $state(false);

  const activeDisplay = $derived($currentPlayback ?? (page.url.pathname.startsWith('/player') ? $standbyPlayback : null));
  const effectiveDurationMs = $derived(durationMs > 0 ? durationMs : (!$currentPlayback ? ($standbyPlayback?.durationMs ?? 0) : 0));
  const progressRatio = $derived(effectiveDurationMs > 0 ? Math.max(0, Math.min(1, currentTimeMs / effectiveDurationMs)) : 0);
  const progressPercent = $derived(progressRatio * 100);

  function syncAnchor(mediaMs: number) {
    anchorMediaMs = mediaMs;
    anchorPerfMs = performance.now();
  }

  function stopPlaybackLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function startPlaybackLoop() {
    stopPlaybackLoop();
    if (!audio || audio.paused) return;
    syncAnchor(audio.currentTime * 1000);
    const step = (now: number) => {
      if (!audio || audio.paused) {
        rafId = 0;
        return;
      }
      if (!isDragging) {
        enforceSegmentEnd();
        const mediaMs = audio.currentTime * 1000;
        if (Math.abs(mediaMs - anchorMediaMs) > 0.5) {
          anchorMediaMs = mediaMs;
          anchorPerfMs = now;
        }
        // Smoothly interpolate between audio clock ticks (clamped to 280ms so buffering never drifts)
        const elapsed = audio.readyState >= 3 ? Math.min(280, Math.max(0, (now - anchorPerfMs) * (audio.playbackRate || 1))) : 0;
        const interpolated = anchorMediaMs + elapsed;
        const clamped = durationMs > 0 ? Math.min(durationMs, interpolated) : interpolated;
        currentTimeMs = clamped;
        currentPlaybackTimeMs.set(clamped);
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  }

  function seekToSegmentStart() {
    if (!audio) return;
    const loop = $playbackLoop;
    if (loop && loop.assetId === $currentPlayback?.assetId) {
      audio.currentTime = loop.startTimeMs / 1000;
    } else if ($currentPlayback?.startTimeMs !== undefined) {
      audio.currentTime = $currentPlayback.startTimeMs / 1000;
    } else {
      audio.currentTime = 0;
    }
    currentTimeMs = audio.currentTime * 1000;
    syncAnchor(currentTimeMs);
    currentPlaybackTimeMs.set(currentTimeMs);
    isPlaying = !audio.paused;
    playbackIsPlaying.set(isPlaying);
  }

  function handleTimeUpdate() {
    if (!audio || isDragging) return;
    enforceSegmentEnd();
    const mediaMs = audio.currentTime * 1000;
    syncAnchor(mediaMs);
    if (!isPlaying) {
      currentTimeMs = mediaMs;
      currentPlaybackTimeMs.set(currentTimeMs);
    }
  }

  function handleDurationChange() {
    if (!audio) return;
    durationMs = audio.duration * 1000;
  }

  function enforceSegmentEnd() {
    if (!audio) return;
    const loop = $playbackLoop;
    if (loop && loop.assetId === $currentPlayback?.assetId) {
      const endSeconds = loop.endTimeMs / 1000;
      if (audio.currentTime >= endSeconds) {
        audio.currentTime = loop.startTimeMs / 1000;
        currentTimeMs = audio.currentTime * 1000;
        currentPlaybackTimeMs.set(currentTimeMs);
        void audio.play().catch(() => {});
      }
      return;
    }
    if ($currentPlayback?.endTimeMs === undefined) return;
    const endSeconds = $currentPlayback.endTimeMs / 1000;
    if (audio.currentTime >= endSeconds) {
      audio.pause();
      audio.currentTime = endSeconds;
      isPlaying = false;
      playbackIsPlaying.set(false);
    }
  }

  function syncVideoState() {
    const v = $viewVideo?.element;
    if (!v) return;
    if (!videoDragging) videoTimeMs = (v.currentTime || 0) * 1000;
    videoDurationMs = Number.isFinite(v.duration) ? v.duration * 1000 : 0;
    videoPlaying = !v.paused && !v.ended;
  }

  function toggleVideoPlay() {
    const v = $viewVideo?.element;
    if (!v) return;
    navigator.vibrate?.(10);
    if (v.paused || v.ended) void v.play().catch(() => {});
    else v.pause();
    syncVideoState();
  }

  $effect(() => {
    const target = videoTarget;
    if (!target) return;
    const v = target.element;
    // The movie owns the sound: pause any audio that is still playing in the background.
    const audioEl = audio;
    if (audioEl && !audioEl.paused) audioEl.pause();
    const events = ['timeupdate', 'play', 'pause', 'ended', 'durationchange', 'loadedmetadata', 'seeked', 'ratechange'];
    for (const name of events) v.addEventListener(name, syncVideoState);
    syncVideoState();
    return () => {
      for (const name of events) v.removeEventListener(name, syncVideoState);
      videoDragging = false;
    };
  });

  const videoProgressRatio = $derived(videoDurationMs > 0 ? Math.max(0, Math.min(1, videoTimeMs / videoDurationMs)) : 0);

  function seekVideoToPointer(event: PointerEvent) {
    const v = $viewVideo?.element;
    if (!v || !progressBarElement || videoDurationMs <= 0) return;
    const rect = progressBarElement.getBoundingClientRect();
    const percent = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    videoTimeMs = percent * videoDurationMs;
    try { v.currentTime = videoTimeMs / 1000; } catch { /* not seekable yet */ }
  }

  function onBarPointerDown(event: PointerEvent) {
    if (!videoMode) { handleProgressPointerDown(event); return; }
    if (!progressBarElement) return;
    event.preventDefault();
    progressBarElement.setPointerCapture(event.pointerId);
    videoDragging = true;
    seekVideoToPointer(event);
  }

  function onBarPointerMove(event: PointerEvent) {
    if (!videoMode) { handleProgressPointerMove(event); return; }
    if (videoDragging) seekVideoToPointer(event);
  }

  function onBarPointerUp(event: PointerEvent) {
    if (!videoMode) { handleProgressPointerUp(event); return; }
    if (!progressBarElement) return;
    try { progressBarElement.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
    if (videoDragging) seekVideoToPointer(event);
    videoDragging = false;
    syncVideoState();
  }

  function onBarPointerCancel(event: PointerEvent) {
    if (!videoMode) { handleProgressPointerCancel(event); return; }
    if (progressBarElement) {
      try { progressBarElement.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
    }
    videoDragging = false;
    syncVideoState();
  }

  function togglePlay() {
    navigator.vibrate?.(10);
    if (!$currentPlayback) {
      const standby = $standbyPlayback;
      if (standby) {
        void loadPlayback(standby.assetId, standby.title, standby.subtitle, {
          ...(standby.albumId ? { albumId: standby.albumId } : {}),
          ...(standby.trackNumber !== undefined ? { trackNumber: standby.trackNumber } : {})
        }).catch(() => {});
      }
      return;
    }
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      seekToSegmentStart();
    } else {
      if ($currentPlayback?.endTimeMs !== undefined && audio.currentTime >= $currentPlayback.endTimeMs / 1000) {
        seekToSegmentStart();
      }
      audio.play().catch(() => {});
    }
  }

  function handlePause() {
    stopPlaybackLoop();
    isPlaying = false;
    playbackIsPlaying.set(false);
    if (audio && !isDragging) {
      currentTimeMs = audio.currentTime * 1000;
      syncAnchor(currentTimeMs);
      currentPlaybackTimeMs.set(currentTimeMs);
    }
  }

  function handlePlay() {
    isPlaying = true;
    playbackIsPlaying.set(true);
    startPlaybackLoop();
  }

  async function handleEnded() {
    if (!audio) return;
    const loop = $playbackLoop;
    if (loop && loop.assetId === $currentPlayback?.assetId) {
      audio.currentTime = loop.startTimeMs / 1000;
      await audio.play().catch(() => {});
      return;
    }
    if ($playbackMode === 'loop-track') {
      seekToSegmentStart();
      await audio.play().catch(() => {});
      return;
    }
    isPlaying = false;
    playbackIsPlaying.set(false);
    const advanced = await advancePlayback().catch(() => false);
    if (advanced) {
      await tick();
      await audio.play().catch(() => {});
    }
  }

  function handleProgressPointerDown(event: PointerEvent) {
    if (!progressBarElement) return;
    if (!$currentPlayback) {
      togglePlay();
      return;
    }
    if (!audio) return;
    event.preventDefault();
    progressBarElement.setPointerCapture(event.pointerId);
    isDragging = true;
    updateSeek(event);
  }

  function handleProgressPointerMove(event: PointerEvent) {
    if (!isDragging) return;
    updateSeek(event);
  }

  function handleProgressPointerUp(event: PointerEvent) {
    if (!isDragging || !progressBarElement) return;
    try {
      progressBarElement.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture release error
    }
    isDragging = false;
    if (audio) {
      audio.currentTime = currentTimeMs / 1000;
    }
  }

  function handleProgressPointerCancel(event: PointerEvent) {
    if (!isDragging || !progressBarElement) return;
    try { progressBarElement.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
    isDragging = false;
  }

  function updateSeek(event: PointerEvent) {
    if (!audio || !progressBarElement || durationMs === 0) return;
    const rect = progressBarElement.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const percent = Math.max(0, Math.min(1, x / rect.width));
    
    let targetTimeMs = percent * durationMs;
    if ($currentPlayback?.startTimeMs !== undefined) {
      targetTimeMs = Math.max($currentPlayback.startTimeMs, targetTimeMs);
    }
    if ($currentPlayback?.endTimeMs !== undefined) {
      targetTimeMs = Math.min($currentPlayback.endTimeMs, targetTimeMs);
    }
    
    currentTimeMs = targetTimeMs;
    syncAnchor(currentTimeMs);
    currentPlaybackTimeMs.set(currentTimeMs);
    audio.currentTime = currentTimeMs / 1000;
  }

  onMount(() => {
    window.addEventListener('aby:toggle-playback', togglePlay);
    const handleSpace = (event: KeyboardEvent) => {
      if (page.url.pathname.startsWith('/player') || page.url.pathname.startsWith('/analysis') || page.url.pathname.startsWith('/view')) return;
      const target = event.target as HTMLElement | null;
      if (!audio || event.code !== 'Space' || event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey
        || target?.closest('input, textarea, select, [contenteditable="true"], dialog[open], [popover]:popover-open')) return;
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener('keydown', handleSpace);
    const unsubscribe = currentPlayback.subscribe((item) => {
      if (audio) {
        if (!item) {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
          isPlaying = false;
          playbackIsPlaying.set(false);
          currentTimeMs = 0;
          durationMs = 0;
          currentPlaybackTimeMs.set(0);
        } else {
          currentTimeMs = item.startTimeMs ?? 0;
          currentPlaybackTimeMs.set(currentTimeMs);
          audio.muted = false;
          if (audio.src !== item.url) {
            audio.src = item.url;
            audio.load();
          } else {
            audio.currentTime = (item.startTimeMs ?? 0) / 1000;
          }
          void audio.play().catch(() => {
            isPlaying = false;
            playbackIsPlaying.set(false);
          });
        }
      }
      if (!item || !('mediaSession' in navigator)) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title,
        artist: item.subtitle,
        album: 'Aby'
      });
    });
    return () => { stopPlaybackLoop(); unsubscribe(); window.removeEventListener('aby:toggle-playback', togglePlay); window.removeEventListener('keydown', handleSpace); };
  });
</script>

<audio
  bind:this={audio}
  class="persistent-player-audio"
  preload="metadata"
  playsinline
  onloadedmetadata={seekToSegmentStart}
  ontimeupdate={handleTimeUpdate}
  ondurationchange={handleDurationChange}
  onended={handleEnded}
  onpause={handlePause}
  onplay={handlePlay}
  style="display: none;"
></audio>

{#if videoMode && videoTarget}
  <aside class="persistent-player video-mode" aria-label="Video controls">
    <div
      bind:this={progressBarElement}
      onpointerdown={onBarPointerDown}
      onpointermove={onBarPointerMove}
      onpointerup={onBarPointerUp}
      onpointercancel={onBarPointerCancel}
      role="slider"
      aria-label="Video progress slider"
      aria-valuemin="0"
      aria-valuemax={videoDurationMs}
      aria-valuenow={videoTimeMs}
      tabindex="0"
      style="position: absolute; inset: 0; cursor: ew-resize; display: flex; align-items: center; z-index: 1; touch-action: none;"
    >
      <div class="progress-fill" style="transform: scaleX({videoProgressRatio});"></div>
      <div class="progress-cursor" style="left: {videoProgressRatio * 100}%;"></div>
    </div>

    <div class="player-content">
      <button
        type="button"
        class="transport-control"
        class:playing={videoPlaying}
        onclick={toggleVideoPlay}
        title={videoPlaying ? 'Pause' : 'Play'}
        aria-label={videoPlaying ? 'Pause video' : 'Play video'}
      >
        <svg viewBox="0 0 32 32" aria-hidden="true">
          {#if videoPlaying}<rect x="8" y="7" width="5" height="18" rx="1" /><rect x="19" y="7" width="5" height="18" rx="1" />{:else}<path d="m11 7 15 9-15 9Z" />{/if}
        </svg>
      </button>
      <div class="track-identity">
        <strong>{videoTarget.title}</strong><span class="identity-divider" aria-hidden="true">|</span><small>{videoTarget.subtitle}</small>
      </div>
      <span class="player-time-display">
        {formatDuration(videoTimeMs)} / -{formatDuration(Math.max(0, videoDurationMs - videoTimeMs))}
      </span>
    </div>
  </aside>
{:else if activeDisplay}

  <aside 
    class:instrument-mode={page.url.pathname.startsWith('/player')} 
    class="persistent-player" 
    aria-label="Persistent media player"
  >

    <!-- Interactive Progress & Drag Area -->
    <div 
      bind:this={progressBarElement}
      onpointerdown={handleProgressPointerDown}
      onpointermove={handleProgressPointerMove}
      onpointerup={handleProgressPointerUp}
      onpointercancel={handleProgressPointerCancel}
      role="slider"
      aria-label="Playback progress slider"
      aria-valuemin="0"
      aria-valuemax={effectiveDurationMs}
      aria-valuenow={currentTimeMs}
      tabindex="0"
      style="position: absolute; inset: 0; cursor: ew-resize; display: flex; align-items: center; z-index: 1; touch-action: none;"
    >
      <!-- Progress Fill (GPU-composited scaleX) -->
      <div class="progress-fill" style="transform: scaleX({progressRatio});"></div>
      
      <!-- Full Height Cursor Line -->
      <div class="progress-cursor" style="left: {progressPercent}%;"></div>
    </div>

    <div class="player-content">
      <button
        type="button"
        class="transport-control"
        class:playing={isPlaying}
        onclick={togglePlay}
        title={isPlaying ? 'Stop' : 'Play'}
        aria-label={isPlaying ? 'Stop playback' : 'Play playback'}
      >
        <svg viewBox="0 0 32 32" aria-hidden="true">
          {#if isPlaying}<rect x="9" y="9" width="14" height="14" rx="1" />{:else}<path d="m11 7 15 9-15 9Z" />{/if}
        </svg>
      </button>
      <div class="track-identity">
        <strong>{activeDisplay.title}</strong><span class="identity-divider" aria-hidden="true">|</span><small>{activeDisplay.subtitle}</small>
      </div>
      <span class="player-time-display">
        {formatDuration(currentTimeMs)} / -{formatDuration(Math.max(0, effectiveDurationMs - currentTimeMs))}
      </span>
    </div>
  </aside>
{/if}

<style>
  .persistent-player{position:fixed;z-index:70;left:0;right:0;bottom:0;width:100%;height:var(--playbar-height);padding:0;background:#101110f5;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-top:1px solid var(--line);overflow:hidden;-webkit-user-select:none;user-select:none;transform:translateZ(0)}
  .progress-fill{position:absolute;inset:0;transform-origin:left center;background:rgba(198,255,82,.16);pointer-events:none;will-change:transform}
  .progress-cursor{position:absolute;top:0;bottom:0;width:2px;background:var(--signal);pointer-events:none;z-index:5;box-shadow:0 0 10px var(--signal);will-change:left}
  .player-content{position:absolute;inset:0;z-index:2;display:flex;align-items:center;gap:clamp(10px,2vw,22px);padding:0 clamp(10px,2vw,20px);pointer-events:none}
  .transport-control{position:relative;display:grid;place-items:center;width:36px;height:36px;flex:0 0 36px;margin:0;padding:0;border:1px solid var(--line);border-radius:50%;background:#101110b3;color:var(--signal);pointer-events:auto;cursor:pointer;touch-action:manipulation}
  .transport-control::after{content:'';position:absolute;inset:-6px}
  .transport-control:focus-visible{outline:2px solid var(--signal);outline-offset:2px}.transport-control:active{transform:scale(.94)}
  .transport-control svg{width:18px;height:18px;fill:currentColor;pointer-events:none}
  .track-identity{display:flex;align-items:baseline;justify-content:flex-start;gap:10px;min-width:0;flex:1;margin-left:clamp(2px,1.5vw,18px)}
  .track-identity strong,.track-identity small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-shadow:0 1px 4px #000}
  .track-identity strong{font:italic 14px Georgia,serif;color:#fff}.track-identity small{font:10px ui-sans-serif,system-ui,sans-serif;color:var(--muted)}.identity-divider{color:var(--muted)}

  .player-time-display {
    flex: 0 0 auto;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-variant-numeric: tabular-nums;
    font-size: 0.95rem;
    line-height: 1;
    color: var(--signal);
    font-weight: 300;
    letter-spacing: -0.04em;
    padding-left: 10px;
  }

  @media (display-mode: standalone) {
    .player-content { bottom: env(safe-area-inset-bottom, 0px); }
  }

  @media (max-width: 760px) {
    .track-identity{flex-direction:column;align-items:stretch;justify-content:center;gap:1px;margin-left:0}.track-identity strong{font-size:12.5px;line-height:1.15}.track-identity small{font-size:9px;line-height:1.15}.identity-divider{display:none}
    .player-content{gap:10px;padding:0 10px}.transport-control{width:36px;height:36px;flex-basis:36px}.transport-control svg{width:18px;height:18px}

    .player-time-display {
      font-size: 0.7rem;
      letter-spacing: -0.02em;
      padding-left: 4px;
    }
  }
</style>
