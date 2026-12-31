<script lang="ts">
  import type { AudioAnalysisDocument } from '$lib/analysis/types';
  import { ANALYSIS_LAYERS, drawLayers, drawWaveform, readoutAt } from '$lib/analysis/layers';
  import { activeLayers } from '$lib/analysis/layer-state';

  let { analysis, playheadS = 0, drawWave = false }: { analysis: AudioAnalysisDocument | null; playheadS?: number; drawWave?: boolean } = $props();
  let canvas = $state<HTMLCanvasElement | null>(null);
  let size = $state({ width: 0, height: 0 });
  const readout = $derived(analysis ? readoutAt(analysis, playheadS, $activeLayers) : []);
  const colorOf = (key: string) => ANALYSIS_LAYERS.find((layer) => layer.key === key)?.color ?? '#fff';

  $effect(() => {
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) size = { width: entry.contentRect.width, height: entry.contentRect.height };
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!canvas || !size.width || !size.height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    if (!analysis) return;
    const view = { width: size.width, height: size.height, durationS: analysis.source.durationS };
    if (drawWave || $activeLayers.has('waveform')) drawWaveform(ctx, analysis, view);
    drawLayers(ctx, analysis, view, $activeLayers);
  });
</script>

<canvas bind:this={canvas} class="analysis-canvas" aria-hidden="true"></canvas>
{#if readout.length}
  <div class="analysis-readout" aria-live="off">
    {#each readout as row (row.key)}<span style={`color:${colorOf(row.key)}`}>{row.text}</span>{/each}
  </div>
{/if}

<style>
  .analysis-canvas{position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none}
  .analysis-readout{position:absolute;z-index:4;top:6px;left:8px;display:grid;gap:1px;max-width:calc(100% - 16px);padding:4px 6px;background:#090a09c4;font:9px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .analysis-readout span{overflow:hidden;text-overflow:ellipsis}
</style>
