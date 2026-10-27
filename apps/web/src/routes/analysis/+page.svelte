<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import type { AnalysisCapture, AudioAnalysisDocument } from '$lib/analysis/types';
  import { listInputDevices, LoopbackRecorder, LOOPBACK_PATTERN, type InputDevice } from '$lib/analysis/recorder';
  import AnalysisCanvas from '$lib/components/AnalysisCanvas.svelte';
  import AnalysisLayerBar from '$lib/components/AnalysisLayerBar.svelte';
  import AnalysisSummary from '$lib/components/AnalysisSummary.svelte';

  let captures = $state<AnalysisCapture[]>([]);
  let selectedId = $state<string | null>(page.url.searchParams.get('capture'));
  let selected = $state<AnalysisCapture | null>(null);
  let analysis = $state<AudioAnalysisDocument | null>(null);
  let message = $state('');

  let devices = $state<InputDevice[]>([]);
  let deviceId = $state('');
  let label = $state('');
  let recorder: LoopbackRecorder | null = null;
  let recording = $state(false);
  let uploading = $state(false);
  let elapsed = $state(0);
  let level = $state(0);
  let meterFrame = 0;

  let audio = $state<HTMLAudioElement | null>(null);
  let stage = $state<HTMLElement | null>(null);
  let playheadS = $state(0);
  let playing = $state(false);
  let playFrame = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const analyzing = $derived(captures.some((capture) => capture.status === 'analyzing' || capture.status === 'downloading'));
  const status = $derived(selected?.status === 'ready' && analysis ? 'ready' : selected?.status === 'failed' ? 'failed' : selected ? 'running' : 'missing');

  async function refresh() {
    const response = await fetch('/api/analysis/captures');
    const body = await response.json();
    if (!response.ok) { message = body.error?.message ?? 'Captures unavailable'; return; }
    captures = body.captures;
    if (!selectedId && captures[0]) selectedId = captures[0].id;
    clearTimeout(pollTimer);
    if (analyzing) pollTimer = setTimeout(refresh, 3000);
  }

  $effect(() => {
    const id = selectedId;
    const capture = captures.find((candidate) => candidate.id === id) ?? null;
    const previous = untrack(() => selected);
    const readyChanged = capture?.status !== previous?.status || capture?.id !== previous?.id;
    selected = capture;
    if (!capture || !readyChanged) return;
    analysis = null;
    playheadS = 0;
    if (capture.status !== 'ready') return;
    void fetch(`/api/analysis/captures/${capture.id}`).then(async (response) => {
      const body = await response.json();
      if (selectedId === capture.id) analysis = body.analysis ?? null;
    });
  });

  async function loadDevices() {
    try {
      devices = await listInputDevices();
      deviceId = devices.find((device) => LOOPBACK_PATTERN.test(device.label))?.deviceId ?? devices[0]?.deviceId ?? '';
      if (!devices.some((device) => LOOPBACK_PATTERN.test(device.label))) message = 'BlackHole 16ch not found among inputs. Install it or route through another loopback.';
    } catch (error) {
      message = error instanceof Error ? `Microphone permission is required to list inputs: ${error.message}` : 'Inputs unavailable';
    }
  }

  function meter() {
    if (!recorder) return;
    elapsed = recorder.seconds;
    level = recorder.peak;
    meterFrame = requestAnimationFrame(meter);
  }

  async function toggleRecording() {
    if (recording) return stopRecording();
    if (!deviceId) await loadDevices();
    if (!deviceId) return;
    recorder = new LoopbackRecorder();
    try {
      await recorder.start(deviceId);
      recording = true;
      message = '';
      meter();
    } catch (error) {
      recorder = null;
      message = error instanceof Error ? error.message : 'Recording failed to start';
    }
  }

  async function upload(body: Blob, source: AnalysisCapture['source'], name: string) {
    uploading = true;
    try {
      const params = new URLSearchParams({ label: name, source });
      const response = await fetch(`/api/analysis/captures?${params}`, { method: 'POST', headers: { 'content-type': body.type || 'application/octet-stream' }, body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? 'Upload failed');
      selectedId = result.capture.id;
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : 'Upload failed';
    } finally {
      uploading = false;
    }
  }

  async function stopRecording() {
    if (!recorder) return;
    cancelAnimationFrame(meterFrame);
    recording = false;
    const take = recorder;
    recorder = null;
    const seconds = take.seconds;
    const wav = await take.stop();
    if (seconds < 3) { message = 'Capture shorter than 3 s was discarded.'; return; }
    await upload(wav, 'browser', label);
    label = '';
  }

  async function uploadFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (file) await upload(file, 'upload', label || file.name.replace(/\.[^.]+$/, ''));
    (event.currentTarget as HTMLInputElement).value = '';
  }

  let youtubeUrl = $state('');

  async function analyzeYoutube(event: SubmitEvent) {
    event.preventDefault();
    if (!youtubeUrl.trim()) return;
    uploading = true;
    try {
      const response = await fetch('/api/analysis/captures/youtube', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: youtubeUrl, label })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? 'YouTube capture failed');
      youtubeUrl = '';
      label = '';
      message = '';
      selectedId = result.capture.id;
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : 'YouTube capture failed';
    } finally {
      uploading = false;
    }
  }

  async function remove(capture: AnalysisCapture) {
    await fetch(`/api/analysis/captures/${capture.id}`, { method: 'DELETE' });
    if (selectedId === capture.id) selectedId = null;
    await refresh();
  }

  function tick() {
    if (audio) playheadS = audio.currentTime;
    playFrame = requestAnimationFrame(tick);
  }

  function seek(seconds: number) {
    if (!audio) return;
    audio.currentTime = Math.max(0, seconds);
    playheadS = audio.currentTime;
  }

  function seekFromPointer(event: PointerEvent) {
    if (!stage || !analysis) return;
    const rect = stage.getBoundingClientRect();
    seek(((event.clientX - rect.left) / rect.width) * analysis.source.durationS);
  }

  function onKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.matches('input, textarea, select, button') || event.metaKey || event.ctrlKey) return;
    if (event.code === 'Space' && audio) {
      event.preventDefault();
      if (audio.paused) void audio.play(); else audio.pause();
    } else if (event.key.toLowerCase() === 'r') {
      event.preventDefault();
      void toggleRecording();
    }
  }

  const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  const sizeLabel = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

  onMount(() => {
    void refresh();
    tick();
    return () => {
      clearTimeout(pollTimer);
      cancelAnimationFrame(playFrame);
      cancelAnimationFrame(meterFrame);
      if (recorder) void recorder.stop();
    };
  });
</script>

<svelte:window onkeydown={onKeydown} />
<svelte:head><title>Analysis · Aby</title></svelte:head>

<main class="analysis-shell">
  <section class="capture-panel" aria-label="Capture">
    <header>
      <h1>Analysis</h1>
      <p>Record any app through BlackHole 16ch, paste a YouTube link, or drop a file. Captures expire automatically.</p>
    </header>
    <div class="recorder">
      <select bind:value={deviceId} onfocus={() => { if (!devices.length) void loadDevices(); }} aria-label="Input device">
        {#if !devices.length}<option value="">Select input (BlackHole 16ch)…</option>{/if}
        {#each devices as device (device.deviceId)}<option value={device.deviceId}>{device.label}</option>{/each}
      </select>
      <input bind:value={label} placeholder="LABEL · artist – title" aria-label="Capture label" />
      <button class="rec" class:live={recording} onclick={toggleRecording} disabled={uploading} title="R · record / stop">
        <span class="dot"></span>{recording ? `STOP ${clock(elapsed)}` : uploading ? 'UPLOADING…' : 'REC'}
      </button>
      <label class="file">FILE<input type="file" accept="audio/*" onchange={uploadFile} disabled={uploading || recording} /></label>
      <form class="youtube" onsubmit={analyzeYoutube}>
        <input bind:value={youtubeUrl} type="url" inputmode="url" placeholder="YOUTUBE LINK · youtube.com/watch?v=…" aria-label="YouTube link" />
        <button type="submit" disabled={uploading || !youtubeUrl.trim()}>ANALYZE</button>
      </form>
      <span class="meter" aria-hidden="true"><i style={`width:${Math.min(100, level * 100)}%`} class:hot={level > 0.98}></i></span>
    </div>
    {#if message}<p class="message">{message}</p>{/if}

    <ul class="capture-list">
      {#each captures as capture (capture.id)}
        <li class:active={capture.id === selectedId}>
          <button class="pick" onclick={() => selectedId = capture.id}>
            <b>{capture.label}</b>
            <span>{capture.source} · {sizeLabel(capture.sizeBytes)}{capture.durationS ? ` · ${clock(capture.durationS)}` : ''}</span>
            <span class={capture.status}>
              {#if capture.status === 'ready' && capture.summary}
                {capture.summary.loudness.integratedLufs ?? '—'} LUFS · {capture.summary.loudness.truePeakDbtp ?? '—'} dBTP · {capture.summary.rhythm.bpm ?? '—'} BPM
              {:else}{capture.status.toUpperCase()}{capture.error ? ` · ${capture.error}` : ''}{/if}
            </span>
          </button>
          <button class="remove" onclick={() => remove(capture)} aria-label={`Delete ${capture.label}`}>×</button>
        </li>
      {:else}
        <li class="empty">No captures yet.</li>
      {/each}
    </ul>
  </section>

  <section class="viewer" aria-label="Layered analysis">
    {#if selected}
      <div class="stage" bind:this={stage} onpointerdown={seekFromPointer} role="slider" tabindex="0" aria-label="Seek" aria-valuemin={0} aria-valuemax={analysis?.source.durationS ?? 0} aria-valuenow={playheadS}>
        <AnalysisCanvas {analysis} {playheadS} drawWave />
        {#if analysis}<span class="playhead" style={`left:${(playheadS / analysis.source.durationS) * 100}%`}></span>{/if}
        {#if !analysis}<div class="stage-empty">{selected.status === 'failed' ? selected.error : selected.status === 'downloading' ? 'Downloading audio from YouTube…' : 'Analyzing… loudness, tonal balance, harmonicity, rhythm, timbre'}</div>{/if}
      </div>
      <AnalysisLayerBar {analysis} status={status} error={selected.error ?? ''} />
      <div class="transport">
        <audio bind:this={audio} src={selected.status === 'downloading' ? undefined : `/api/analysis/captures/${selected.id}/audio`} preload="metadata" onplay={() => playing = true} onpause={() => playing = false}></audio>
        <button onclick={() => audio && (audio.paused ? audio.play() : audio.pause())}>{playing ? 'PAUSE' : 'PLAY'}</button>
        <span>{clock(playheadS)} / {clock(analysis?.source.durationS ?? selected.durationS ?? 0)}</span>
        <span class="hint">space play · 1–8 layers · 0 all · r rec</span>
      </div>
      {#if analysis}<AnalysisSummary {analysis} onseek={seek} />{/if}
    {:else}
      <div class="stage-empty standalone">Select or record a capture.</div>
    {/if}
  </section>
</main>

<style>
  .analysis-shell{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:1px;min-height:calc(100dvh - 120px);background:var(--line);font:10px ui-monospace,SFMono-Regular,Menlo,monospace}
  .capture-panel,.viewer{background:var(--bg,#0b0c0b);min-width:0}
  .capture-panel{display:flex;flex-direction:column;gap:10px;padding:14px}
  h1{margin:0;font:600 13px ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--signal)}
  header p{margin:4px 0 0;color:var(--muted);line-height:1.5}
  .recorder{display:grid;grid-template-columns:1fr auto;gap:6px}
  .recorder select,.recorder input{grid-column:1/-1;min-height:32px;padding:0 8px;border:1px solid var(--line);background:#0d0e0d;color:#e9ebe4;font:inherit}
  .rec,.file{min-height:36px;display:inline-flex;align-items:center;justify-content:center;gap:8px;border:1px solid var(--line);background:transparent;color:#e9ebe4;font:inherit;letter-spacing:.1em;cursor:pointer}
  .rec .dot{width:9px;height:9px;border-radius:50%;background:#ff5a4a}
  .rec.live{border-color:#ff5a4a;color:#ff8e78}
  .rec.live .dot{animation:blink 1s steps(2) infinite}
  .file{padding:0 12px}.file input{display:none}
  .youtube{grid-column:1/-1;display:grid;grid-template-columns:1fr auto;gap:6px}.youtube input{min-height:32px;padding:0 8px;border:1px solid var(--line);background:#0d0e0d;color:#e9ebe4;font:inherit}.youtube button{border:1px solid var(--line);background:transparent;color:var(--signal);font:inherit;letter-spacing:.1em;padding:0 12px;cursor:pointer}.youtube button:disabled{opacity:.4}
  .meter{grid-column:1/-1;height:4px;background:#1a1b1a}.meter i{display:block;height:100%;background:var(--signal)}.meter i.hot{background:#ff5a4a}
  .message{margin:0;color:#ff8e78;line-height:1.5}
  .capture-list{list-style:none;margin:0;padding:0;display:grid;gap:1px;overflow:auto}
  .capture-list li{display:grid;grid-template-columns:1fr 32px;background:var(--surface)}
  .capture-list li.active{outline:1px solid var(--signal)}
  .pick{display:grid;gap:2px;padding:8px 10px;border:0;background:transparent;color:#e9ebe4;font:inherit;text-align:left;cursor:pointer;min-width:0}
  .pick b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .pick span{color:var(--muted)}.pick .ready{color:var(--signal)}.pick .failed{color:#ff8e78}.pick .analyzing,.pick .downloading{animation:pulse 1s ease-in-out infinite alternate}
  .remove{border:0;background:transparent;color:var(--muted);font-size:16px;cursor:pointer}
  .empty{padding:10px;color:var(--muted)}
  .viewer{display:flex;flex-direction:column;min-height:0}
  .stage{position:relative;height:min(52vh,460px);min-height:240px;background:#090a09;cursor:crosshair;touch-action:none}
  .playhead{position:absolute;top:0;bottom:0;width:1px;background:#fff;box-shadow:0 0 8px #fff;z-index:5;pointer-events:none}
  .stage-empty{position:absolute;inset:0;display:grid;place-items:center;padding:20px;color:var(--muted);text-align:center;animation:pulse 1.2s ease-in-out infinite alternate}
  .stage-empty.standalone{position:static;min-height:300px;animation:none}
  .transport{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:8px 12px;border-top:1px solid var(--line);color:var(--muted)}
  .transport audio{display:none}
  .transport button{border:1px solid var(--line);background:transparent;color:var(--signal);font:inherit;letter-spacing:.1em;padding:6px 12px;cursor:pointer}
  .hint{margin-left:auto}
  @keyframes blink{to{opacity:0}}
  @keyframes pulse{to{opacity:.45}}
  @media (max-width:820px){.analysis-shell{grid-template-columns:1fr}.capture-list{max-height:220px}.stage{height:44vh}.hint{display:none}}
</style>
