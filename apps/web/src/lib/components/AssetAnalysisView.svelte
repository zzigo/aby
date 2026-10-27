<script lang="ts">
  import type { Asset } from '@zztt/aby-domain';
  import { currentPlayback, currentPlaybackTimeMs } from '$lib/player';
  import { formatDuration } from '$lib/presentation';
  import { followAssetAnalysis, type ClientAnalysisView } from '$lib/analysis/client';
  import AnalysisCanvas from './AnalysisCanvas.svelte';
  import AnalysisLayerBar from './AnalysisLayerBar.svelte';
  import AnalysisSummary from './AnalysisSummary.svelte';

  let { asset, onplay }: { asset: Asset; onplay: () => void } = $props();
  let view = $state<ClientAnalysisView>({ status: 'missing', analysis: null, error: '' });
  let follower: ReturnType<typeof followAssetAnalysis> | null = null;
  let stage = $state<HTMLElement | null>(null);
  let cursorMs = $state(0);
  const durationMs = $derived(asset.technicalMetadata.durationMs);
  const playheadMs = $derived($currentPlayback?.assetId === asset.id ? $currentPlaybackTimeMs : cursorMs);

  $effect(() => {
    const assetId = asset.id;
    void asset.checksumSha256;
    view = { status: 'missing', analysis: null, error: '' };
    cursorMs = 0;
    const current = followAssetAnalysis(assetId, (next) => { view = next; });
    follower = current;
    return () => { current.stop(); if (follower === current) follower = null; };
  });

  function seek(seconds: number) {
    const ms = Math.max(0, Math.min(durationMs, Math.round(seconds * 1000)));
    cursorMs = ms;
    if ($currentPlayback?.assetId !== asset.id) { onplay(); return; }
    const audio = document.querySelector<HTMLAudioElement>('.persistent-player audio');
    if (!audio) return;
    audio.currentTime = ms / 1000;
    currentPlaybackTimeMs.set(ms);
  }

  function seekFromPointer(event: PointerEvent) {
    if (!stage || durationMs <= 0) return;
    const rect = stage.getBoundingClientRect();
    seek(((event.clientX - rect.left) / rect.width) * durationMs / 1000);
  }
</script>

<div class="asset-analysis" ontouchstart={(event) => event.stopPropagation()} ontouchend={(event) => event.stopPropagation()} role="region" aria-label="Analysis">
  <div class="stage" bind:this={stage} onpointerdown={seekFromPointer} role="slider" tabindex="0" aria-label="Analysis playback cursor" aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={playheadMs}>
    <AnalysisCanvas analysis={view.analysis} playheadS={playheadMs / 1000} drawWave />
    {#if view.analysis}
      <span class="playhead" style={`left:${durationMs > 0 ? (playheadMs / durationMs) * 100 : 0}%`}></span>
    {:else}
      <div class="empty" class:pending={view.status === 'running'}>
        {#if view.status === 'running'}Analyzing · EBU R128, tonal balance, harmonicity, rhythm, timbre…
        {:else if view.status === 'failed'}{view.error}
        {:else if view.status === 'unavailable'}Analysis unavailable for this asset.
        {:else}Not analyzed yet · press ANALYZE or any key 1–8{/if}
      </div>
    {/if}
    <span class="clock start">00:00</span><span class="clock end">{formatDuration(durationMs)}</span>
  </div>
  <AnalysisLayerBar analysis={view.analysis} status={view.status} error={view.error} onanalyze={() => follower?.start()} />
  {#if view.analysis}
    <div class="summary-scroll"><AnalysisSummary analysis={view.analysis} onseek={seek} /></div>
  {/if}
</div>

<style>
  .asset-analysis{width:100%;height:100%;display:grid;grid-template-rows:minmax(180px,55%) auto minmax(0,1fr);background:#090a09;min-height:0}
  .stage{position:relative;min-height:0;overflow:hidden;cursor:crosshair;touch-action:none;user-select:none}
  .playhead{position:absolute;top:0;bottom:0;width:1px;background:#fff;box-shadow:0 0 8px #fff;pointer-events:none;z-index:5}
  .empty{position:absolute;inset:0;display:grid;place-items:center;padding:20px;color:var(--muted);font:10px ui-monospace,monospace;text-align:center}
  .empty.pending{color:var(--signal);animation:pulse 1.2s ease-in-out infinite alternate}
  .clock{position:absolute;z-index:4;bottom:6px;color:var(--muted);font:9px ui-monospace,monospace;pointer-events:none}.clock.start{left:9px}.clock.end{right:9px}
  .summary-scroll{min-height:0;overflow:auto}
  @keyframes pulse{to{opacity:.45}}
</style>
