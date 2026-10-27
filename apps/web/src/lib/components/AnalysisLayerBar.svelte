<script lang="ts">
  import type { AudioAnalysisDocument } from '$lib/analysis/types';
  import { ANALYSIS_LAYERS, formatHz } from '$lib/analysis/layers';
  import { activeLayers, handleLayerHotkey, toggleAllLayers, toggleLayer } from '$lib/analysis/layer-state';

  let {
    analysis,
    status,
    error = '',
    onanalyze
  }: {
    analysis: AudioAnalysisDocument | null;
    status: 'missing' | 'running' | 'failed' | 'ready' | 'unavailable';
    error?: string;
    onanalyze?: () => void;
  } = $props();

  const loud = $derived(analysis?.summary.loudness);
  const rhythm = $derived(analysis?.summary.rhythm);
  const show = (value: number | null | undefined, digits = 1) => (value === null || value === undefined ? '—' : value.toFixed(digits));

  function onKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || !/^[0-8]$/.test(event.key)) return;
    if (target?.matches('input, textarea, select, [contenteditable="true"]')) return;
    if (status !== 'ready') {
      if (status === 'missing' || status === 'failed') {
        event.preventDefault();
        onanalyze?.();
      }
      return;
    }
    if (handleLayerHotkey(event)) event.preventDefault();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="layer-bar" role="toolbar" aria-label="Analysis layers">
  <div class="chips">
    {#each ANALYSIS_LAYERS as layer (layer.key)}
      <button
        class:on={$activeLayers.has(layer.key)}
        style={`--layer:${layer.color}`}
        disabled={status !== 'ready'}
        onclick={() => toggleLayer(layer.key)}
        title={`${layer.hotkey} · ${layer.title}`}
        aria-pressed={$activeLayers.has(layer.key)}
      ><kbd>{layer.hotkey}</kbd>{layer.short}</button>
    {/each}
    <button class="all" disabled={status !== 'ready'} onclick={toggleAllLayers} title="0 · all layers on/off"><kbd>0</kbd></button>
  </div>
  <div class="metrics">
    {#if status === 'ready' && loud && rhythm && analysis}
      <span title="Integrated loudness (BS.1770-4)">I <strong class="integrated">{show(loud.integratedLufs)}</strong> LUFS</span>
      <span title="True peak, 4× oversampled">TP {show(loud.truePeakDbtp)} dBTP</span>
      <span title="Peak-to-loudness ratio: true peak − integrated">PLR {show(loud.plrDb)}</span>
      <span title="Loudness range (EBU Tech 3342)">LRA {show(loud.lraLu)} LU</span>
      <span title={`Beat tracker: ${analysis.analyzer.beatBackend}`}>{show(rhythm.bpm, 0)} BPM</span>
      <span title="Energy-weighted mean spectral centroid">{formatHz(analysis.summary.centroidHz.mean)}</span>
      <span title="Mean harmonic share after HPSS">H {show(analysis.summary.harmonicity.mean, 2)}</span>
    {:else if status === 'running'}
      <span class="pending">ANALYZING · Essentia + EBU R128…</span>
    {:else if status === 'failed'}
      <span class="failure" title={error}>ANALYSIS FAILED</span><button class="run" onclick={() => onanalyze?.()}>RETRY</button>
    {:else if status === 'missing'}
      <button class="run" onclick={() => onanalyze?.()}>ANALYZE</button><span>press 1–8</span>
    {:else}
      <span>analysis unavailable</span>
    {/if}
  </div>
</div>

<style>
  .layer-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:5px 10px;border-top:1px solid var(--line);background:#0d0e0d;font:9px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted)}
  .chips{display:flex;flex-wrap:wrap;gap:4px}
  .chips button{display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:0 7px;border:1px solid #2a2c29;background:transparent;color:var(--muted);font:inherit;letter-spacing:.06em;cursor:pointer}
  .chips button.on{border-color:var(--layer);color:var(--layer);background:color-mix(in srgb,var(--layer) 12%,transparent)}
  .chips button:disabled{opacity:.4;cursor:default}
  kbd{font:inherit;opacity:.6}
  .metrics{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin-left:auto}
  .metrics span{white-space:nowrap}
  .integrated{color:var(--signal);font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}
  .run{border:0;background:transparent;color:var(--signal);font:inherit;letter-spacing:.08em;cursor:pointer;padding:4px 0}
  .pending{color:var(--signal);animation:pulse 1s ease-in-out infinite alternate}
  .failure{color:#ff8e78}
  @keyframes pulse{to{opacity:.4}}
  @media (max-width:640px){.metrics{margin-left:0}}
</style>
