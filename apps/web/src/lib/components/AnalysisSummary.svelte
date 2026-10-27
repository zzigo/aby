<script lang="ts">
  import type { AudioAnalysisDocument } from '$lib/analysis/types';
  import { BAND_COLORS, formatHz, zoneColor } from '$lib/analysis/layers';

  let { analysis, onseek }: { analysis: AudioAnalysisDocument; onseek?: (seconds: number) => void } = $props();
  const s = $derived(analysis.summary);
  const show = (value: number | null | undefined, digits = 1) => (value === null || value === undefined ? '—' : value.toFixed(digits));
  const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

  // Third-octave long-term spectrum, drawn as a polyline over 25 Hz – 16 kHz.
  const curve = $derived.by(() => {
    const values = s.tonalBalance.thirdOctave.relativeDb;
    const finite = values.filter((v): v is number => v !== null);
    if (!finite.length) return '';
    const top = Math.max(...finite);
    const floor = top - 48;
    return values.map((v, i) => {
      const x = (i / (values.length - 1)) * 100;
      const y = 40 * (1 - (Math.max(floor, v ?? floor) - floor) / 48);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(' ');
  });
  const maxShare = $derived(Math.max(...s.tonalBalance.bands.map((b) => (b.relativeDb === null ? 0 : 10 ** (b.relativeDb / 10)))));
</script>

<section class="summary" aria-label="Analysis summary">
  <div class="block">
    <h3>Loudness · BS.1770-4</h3>
    <dl>
      <div class="integrated"><dt>Integrated</dt><dd><strong>{show(s.loudness.integratedLufs)}</strong> LUFS</dd></div>
      <div><dt>True peak</dt><dd>{show(s.loudness.truePeakDbtp)} dBTP</dd></div>
      <div><dt>PLR</dt><dd>{show(s.loudness.plrDb)} dB</dd></div>
      <div><dt>LRA</dt><dd>{show(s.loudness.lraLu)} LU</dd></div>
      <div><dt>Max S / M</dt><dd>{show(s.loudness.maxShortTermLufs)} / {show(s.loudness.maxMomentaryLufs)}</dd></div>
      <div><dt>Sample peak</dt><dd>{show(s.loudness.samplePeakDbfs)} dBFS</dd></div>
    </dl>
  </div>

  <div class="block">
    <h3>Tonal balance</h3>
    <ul class="bands">
      {#each s.tonalBalance.bands as band (band.key)}
        {@const share = band.relativeDb === null ? 0 : 10 ** (band.relativeDb / 10)}
        <li>
          <span class="name">{band.label}</span>
          <span class="range">{band.loHz < 1000 ? band.loHz : `${band.loHz / 1000}k`}–{band.hiHz < 1000 ? band.hiHz : `${band.hiHz / 1000}k`}</span>
          <span class="bar"><i style={`width:${(maxShare ? share / maxShare : 0) * 100}%;background:${BAND_COLORS[band.key]}`}></i></span>
          <span class="value">{show(band.relativeDb)} dB</span>
        </li>
      {/each}
    </ul>
    <svg class="ltas" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Third-octave long-term spectrum">
      <polyline points={curve} />
    </svg>
    <div class="axis"><span>25 Hz</span><span>1 kHz</span><span>16 kHz</span></div>
  </div>

  <div class="block">
    <h3>Spectrum and rhythm</h3>
    <dl>
      <div><dt>Centroid</dt><dd>{formatHz(s.centroidHz.mean)} (p10–p90 {formatHz(s.centroidHz.p10)}–{formatHz(s.centroidHz.p90)})</dd></div>
      <div><dt>Harmonicity</dt><dd>{show(s.harmonicity.mean, 2)} ± {show(s.harmonicity.std, 2)}</dd></div>
      <div><dt>Flatness</dt><dd>{show(s.flatnessDb.mean)} dB</dd></div>
      <div><dt>Tempo</dt><dd>{show(s.rhythm.bpm)} BPM · {analysis.analyzer.beatBackend}</dd></div>
      <div><dt>Onsets</dt><dd>{show(s.rhythm.onsetRate, 2)} /s · pulse clarity {show(s.rhythm.pulseClarity, 2)}</dd></div>
      <div><dt>Rhythmic change</dt><dd>{show(s.rhythm.rhythmicChange, 2)} · tempo σ {show(s.rhythm.tempoStabilityBpm, 1)} BPM</dd></div>
    </dl>
  </div>

  <div class="block">
    <h3>Timbral zones · {s.timbre.zoneCount} classes / {s.timbre.segmentCount} segments</h3>
    <ol class="zones">
      {#each analysis.zones as zone (zone.start)}
        <li>
          <button onclick={() => onseek?.(zone.start)} style={`--zone:${zoneColor(zone.label)}`}>
            <b>{zone.label}</b><span>{clock(zone.start)}–{clock(zone.end)}</span>
            <span>{formatHz(zone.centroidHz)}</span><span>H {show(zone.harmonicity, 2)}</span><span>{show(zone.levelDbfs)} dBFS</span>
          </button>
        </li>
      {/each}
    </ol>
  </div>
</section>

<style>
  .summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1px;background:var(--line);border:1px solid var(--line);font:10px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
  .block{padding:12px 14px;background:var(--surface);min-width:0}
  h3{margin:0 0 8px;color:var(--muted);font:inherit;font-size:9px;letter-spacing:.12em;text-transform:uppercase}
  dl{margin:0;display:grid;gap:3px}
  dl div{display:flex;justify-content:space-between;gap:12px;padding:0;border:0;margin:0}
  dt{color:var(--muted);padding:0;font:inherit}
  dd{margin:0;padding:0;color:#e9ebe4;text-align:right;font:inherit}
  .integrated{align-items:baseline;margin-bottom:4px}.integrated strong{color:var(--signal);font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
  .bands{list-style:none;margin:0;padding:0;display:grid;gap:3px}
  .bands li{display:grid;grid-template-columns:70px 64px 1fr 56px;align-items:center;gap:6px}
  .name{color:#e9ebe4}.range{color:var(--muted)}.value{text-align:right;color:#e9ebe4}
  .bar{height:7px;background:#0d0e0d}.bar i{display:block;height:100%}
  .ltas{width:100%;height:56px;margin-top:10px;background:#0d0e0d}
  .ltas polyline{fill:none;stroke:var(--signal);stroke-width:1.2;vector-effect:non-scaling-stroke}
  .axis{display:flex;justify-content:space-between;color:var(--muted);font-size:8px}
  .zones{list-style:none;margin:0;padding:0;display:grid;gap:2px;max-height:180px;overflow:auto}
  .zones button{width:100%;display:grid;grid-template-columns:18px 84px 1fr 52px 80px;white-space:nowrap;gap:6px;padding:3px 4px;border:0;border-left:3px solid var(--zone);background:transparent;color:#e9ebe4;font:inherit;text-align:left;cursor:pointer}
  .zones button:hover{background:#ffffff0a}
  .zones b{color:var(--zone)}
  @media (max-width:420px){.bands li{grid-template-columns:62px 1fr 52px}.range{display:none}.zones button{grid-template-columns:18px 1fr 64px}.zones button span:nth-of-type(3),.zones button span:nth-of-type(4){display:none}}
</style>
