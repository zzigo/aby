import { TONAL_BAND_KEYS, type AudioAnalysisDocument, type Series } from './types';

/**
 * Layer catalogue for the Sonic-Visualiser-like overlay. Each layer draws on a shared
 * canvas with its own vertical scale; keys 1–8 toggle them, 0 toggles all.
 */
export const ANALYSIS_LAYERS = [
  { key: 'balance', hotkey: '1', short: 'BAL', title: 'Tonal balance', color: '#f2c661' },
  { key: 'loudness', hotkey: '2', short: 'LUF', title: 'Loudness (M / S)', color: '#ff8a7a' },
  { key: 'centroid', hotkey: '3', short: 'CEN', title: 'Spectral centroid', color: '#74f0ff' },
  { key: 'harmonicity', hotkey: '4', short: 'HAR', title: 'Harmonicity', color: '#9ff3c5' },
  { key: 'rhythm', hotkey: '5', short: 'RHY', title: 'Rhythmic change', color: '#c79bff' },
  { key: 'beats', hotkey: '6', short: 'BPM', title: 'Beats and local tempo', color: '#ffffff' },
  { key: 'zones', hotkey: '7', short: 'ZON', title: 'Timbral zones', color: '#ff9fe0' },
  { key: 'timbre', hotkey: '8', short: 'TMB', title: 'Timbral trajectory', color: '#c6ff52' },
  { key: 'waveform', hotkey: '9', short: 'WAV', title: 'Waveform', color: '#9ea39a' }
] as const;

export type AnalysisLayerKey = (typeof ANALYSIS_LAYERS)[number]['key'];

export const BAND_COLORS: Record<(typeof TONAL_BAND_KEYS)[number], string> = {
  sub: '#7a2e1f', bass: '#b8492b', lowMid: '#d9822b', mid: '#d8c14a', upperMid: '#7fbf6a', presence: '#3f9fb5', air: '#8c7fe0'
};

const ZONE_PALETTE = ['#ff9fe0', '#74f0ff', '#f2c661', '#9ff3c5', '#c79bff', '#ff8a7a', '#c6ff52', '#8fb3ff'];

export function zoneColor(label: string): string {
  return ZONE_PALETTE[(label.charCodeAt(0) - 65) % ZONE_PALETTE.length] ?? '#ffffff';
}

export interface Viewport {
  width: number;
  height: number;
  durationS: number;
}

function sampleAt(series: Series, hopS: number, timeS: number): number | null {
  const index = Math.floor(timeS / hopS);
  return series[Math.max(0, Math.min(series.length - 1, index))] ?? null;
}

/** Peak-preserving reduction of a series to one value per pixel column. */
function columns(series: Series, hopS: number, view: Viewport, mode: 'mean' | 'max' = 'mean'): Array<number | null> {
  const out = new Array<number | null>(Math.max(1, Math.round(view.width)));
  const perPixel = view.durationS / out.length / hopS;
  for (let x = 0; x < out.length; x += 1) {
    const from = Math.floor(x * perPixel);
    const to = Math.max(from + 1, Math.floor((x + 1) * perPixel));
    let total = 0;
    let count = 0;
    let peak = -Infinity;
    for (let i = from; i < to && i < series.length; i += 1) {
      const value = series[i];
      if (value === null || value === undefined) continue;
      total += value;
      count += 1;
      if (value > peak) peak = value;
    }
    out[x] = count ? (mode === 'max' ? peak : total / count) : null;
  }
  return out;
}

function smooth(values: Array<number | null>, radius: number): Array<number | null> {
  if (radius <= 0) return values;
  return values.map((value, index) => {
    if (value === null) return null;
    let total = 0;
    let count = 0;
    for (let k = index - radius; k <= index + radius; k += 1) {
      const neighbour = values[k];
      if (neighbour !== null && neighbour !== undefined) { total += neighbour; count += 1; }
    }
    return count ? total / count : null;
  });
}

function strokeCurve(ctx: CanvasRenderingContext2D, values: Array<number | null>, toY: (value: number) => number, color: string, width = 1.4, fill?: { baseline: number; alpha: number }) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  let open = false;
  let lastX = 0;
  ctx.beginPath();
  values.forEach((value, x) => {
    if (value === null) {
      open = false;
      return;
    }
    const y = toY(value);
    if (!open) { ctx.moveTo(x, y); open = true; } else ctx.lineTo(x, y);
    lastX = x;
  });
  ctx.stroke();
  if (fill) {
    ctx.beginPath();
    let started = false;
    values.forEach((value, x) => {
      if (value === null) return;
      if (!started) { ctx.moveTo(x, fill.baseline); started = true; }
      ctx.lineTo(x, toY(value));
    });
    if (started) {
      ctx.lineTo(lastX, fill.baseline);
      ctx.closePath();
      ctx.globalAlpha = fill.alpha;
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
  ctx.restore();
}

function scaleLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  ctx.save();
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function drawWaveform(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport) {
  const { min, max } = doc.waveform;
  const mid = view.height / 2;
  ctx.save();
  ctx.fillStyle = '#c6ff52';
  ctx.globalAlpha = 0.55;
  const perPixel = min.length / view.width;
  for (let x = 0; x < view.width; x += 1) {
    const from = Math.floor(x * perPixel);
    const to = Math.max(from + 1, Math.floor((x + 1) * perPixel));
    let low = 0;
    let high = 0;
    for (let i = from; i < to && i < min.length; i += 1) {
      low = Math.min(low, min[i] ?? 0);
      high = Math.max(high, max[i] ?? 0);
    }
    const top = mid - Math.sqrt(Math.max(0, high)) * mid * 0.95;
    const bottom = mid + Math.sqrt(Math.max(0, -low)) * mid * 0.95;
    ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
  }
  ctx.restore();
}

function drawBalance(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport) {
  const hop = doc.timeline.hopS;
  const powers = TONAL_BAND_KEYS.map((key) => smooth(columns(
    doc.timeline.series.bandsDbfs[key].map((db) => (db === null ? null : 10 ** (db / 10))), hop, view
  ), 2));
  ctx.save();
  ctx.globalAlpha = 0.5;
  for (let x = 0; x < view.width; x += 1) {
    const values = powers.map((band) => band[x] ?? 0);
    const total = values.reduce((sum, value) => sum + (value ?? 0), 0);
    if (total <= 0) continue;
    let y = view.height;
    TONAL_BAND_KEYS.forEach((key, index) => {
      const share = (values[index] ?? 0) / total;
      const h = share * view.height;
      ctx.fillStyle = BAND_COLORS[key];
      ctx.fillRect(x, y - h, 1, h);
      y -= h;
    });
  }
  ctx.restore();
}

function drawLoudness(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, color: string) {
  const floor = -60;
  const toY = (lufs: number) => view.height * (1 - (Math.max(floor, Math.min(0, lufs)) - floor) / -floor);
  const series = doc.timeline.series;
  strokeCurve(ctx, columns(series.momentaryLufs, doc.timeline.hopS, view, 'max'), toY, color, 0.8);
  strokeCurve(ctx, columns(series.shortTermLufs, doc.timeline.hopS, view), toY, color, 2, { baseline: view.height, alpha: 0.12 });
  const integrated = doc.summary.loudness.integratedLufs;
  if (integrated !== null) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, toY(integrated));
    ctx.lineTo(view.width, toY(integrated));
    ctx.stroke();
    ctx.restore();
    scaleLabel(ctx, `I ${integrated} LUFS`, 6, toY(integrated) - 4, color);
  }
  for (const mark of [-10, -20, -30, -40]) scaleLabel(ctx, String(mark), view.width - 22, toY(mark) + 3, '#999d96');
}

const LOG_MIN = Math.log2(50);
const LOG_MAX = Math.log2(16_000);

export function centroidToY(hz: number, height: number) {
  return height * (1 - (Math.log2(Math.max(50, Math.min(16_000, hz))) - LOG_MIN) / (LOG_MAX - LOG_MIN));
}

function drawCentroid(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, color: string) {
  strokeCurve(ctx, smooth(columns(doc.timeline.series.centroidHz, doc.timeline.hopS, view), 2), (hz) => centroidToY(hz, view.height), color, 1.6);
  for (const hz of [100, 1000, 10_000]) scaleLabel(ctx, hz >= 1000 ? `${hz / 1000}k` : String(hz), view.width - 22, centroidToY(hz, view.height) + 3, color);
}

function drawHarmonicity(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, color: string) {
  const toY = (value: number) => view.height * (1 - value);
  strokeCurve(ctx, smooth(columns(doc.timeline.series.harmonicity, doc.timeline.hopS, view), 3), toY, color, 1.6, { baseline: view.height, alpha: 0.1 });
  scaleLabel(ctx, 'H 1.0', view.width - 30, 10, color);
}

function drawRhythm(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, color: string) {
  const onset = columns(doc.timeline.series.onsetStrength, doc.timeline.hopS, view, 'max');
  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.25;
  onset.forEach((value, x) => {
    if (value === null) return;
    const h = Math.min(1, value) * view.height * 0.35;
    ctx.fillRect(x, view.height - h, 1, h);
  });
  ctx.restore();
  strokeCurve(ctx, smooth(columns(doc.timeline.series.rhythmicNovelty, doc.timeline.hopS, view), 2), (v) => view.height * (1 - 0.95 * v), color, 1.8);
  const density = columns(doc.timeline.series.onsetDensity, doc.timeline.hopS, view);
  strokeCurve(ctx, smooth(density, 3), (v) => view.height * (1 - Math.min(1, v / 12)), color, 0.8);
  scaleLabel(ctx, 'novelty · onsets/s', 6, 10, color);
}

function drawBeats(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, color: string) {
  const downbeats = new Set(doc.events.downbeats.map((t) => Math.round(t * 100)));
  const pxPerS = view.width / view.durationS;
  ctx.save();
  ctx.strokeStyle = color;
  const dense = doc.events.beats.length > view.width / 3;
  for (const t of doc.events.beats) {
    const x = Math.round(t * pxPerS) + 0.5;
    const isDown = downbeats.has(Math.round(t * 100));
    ctx.globalAlpha = isDown ? 0.9 : dense ? 0.25 : 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, isDown ? 18 : 9);
    ctx.stroke();
  }
  ctx.restore();
  const tempo = doc.timeline.series.beatBpm.some((v) => v !== null) ? doc.timeline.series.beatBpm : doc.timeline.series.localBpm;
  const toY = (bpm: number) => view.height * (1 - (Math.max(40, Math.min(240, bpm)) - 40) / 200);
  strokeCurve(ctx, smooth(columns(tempo, doc.timeline.hopS, view), 3), toY, color, 1.2);
  for (const bpm of [60, 120, 180]) scaleLabel(ctx, `${bpm}`, view.width - 22, toY(bpm) + 3, color);
}

function drawZones(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, color: string) {
  const pxPerS = view.width / view.durationS;
  ctx.save();
  for (const zone of doc.zones) {
    const x = zone.start * pxPerS;
    const w = (zone.end - zone.start) * pxPerS;
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = zoneColor(zone.label);
    ctx.fillRect(x, 0, w, view.height);
    ctx.globalAlpha = 0.9;
    ctx.fillRect(x, 0, w, 3);
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    if (w > 14) ctx.fillText(zone.label, x + 4, 15);
  }
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = color;
  for (const t of doc.events.timbreBoundaries) {
    const x = Math.round(t * pxPerS) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, view.height);
    ctx.stroke();
  }
  ctx.restore();
  strokeCurve(ctx, columns(doc.timbreTrajectory.novelty, doc.timbreTrajectory.hopS, view), (v) => view.height * (1 - 0.9 * v), color, 1, { baseline: view.height, alpha: 0.08 });
}

function drawTimbreTrajectory(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport) {
  const strip = Math.max(10, Math.round(view.height * 0.06));
  const hop = doc.timbreTrajectory.hopS;
  const colors = doc.timbreTrajectory.color;
  ctx.save();
  for (let x = 0; x < view.width; x += 1) {
    const row = colors[Math.min(colors.length - 1, Math.floor((x / view.width) * view.durationS / hop))];
    if (!row) continue;
    const [r, g, b] = row.map((v) => Math.round(40 + 215 * v));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(x, view.height - strip, 1, strip);
  }
  ctx.restore();
}

export function drawLayers(ctx: CanvasRenderingContext2D, doc: AudioAnalysisDocument, view: Viewport, active: ReadonlySet<AnalysisLayerKey>) {
  const color = (key: AnalysisLayerKey) => ANALYSIS_LAYERS.find((layer) => layer.key === key)!.color;
  if (active.has('balance')) drawBalance(ctx, doc, view);
  if (active.has('zones')) drawZones(ctx, doc, view, color('zones'));
  if (active.has('loudness')) drawLoudness(ctx, doc, view, color('loudness'));
  if (active.has('centroid')) drawCentroid(ctx, doc, view, color('centroid'));
  if (active.has('harmonicity')) drawHarmonicity(ctx, doc, view, color('harmonicity'));
  if (active.has('rhythm')) drawRhythm(ctx, doc, view, color('rhythm'));
  if (active.has('beats')) drawBeats(ctx, doc, view, color('beats'));
  if (active.has('timbre')) drawTimbreTrajectory(ctx, doc, view);
}

const fmt = (value: number | null | undefined, digits = 1, unit = '') =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}${unit}`;

export function formatHz(hz: number | null | undefined): string {
  if (hz === null || hz === undefined) return '—';
  return hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`;
}

/** Values of the active layers at one instant, for the HUD readout. */
export function readoutAt(doc: AudioAnalysisDocument, timeS: number, active: ReadonlySet<AnalysisLayerKey>): Array<{ key: AnalysisLayerKey; text: string }> {
  const s = doc.timeline.series;
  const hop = doc.timeline.hopS;
  const at = (series: Series) => sampleAt(series, hop, timeS);
  const rows: Array<{ key: AnalysisLayerKey; text: string }> = [];
  if (active.has('balance')) {
    const powers = TONAL_BAND_KEYS.map((key) => { const db = at(s.bandsDbfs[key]); return db === null ? 0 : 10 ** (db / 10); });
    const total = powers.reduce((sum, p) => sum + p, 0);
    rows.push({ key: 'balance', text: total > 0 ? TONAL_BAND_KEYS.map((key, i) => `${key} ${Math.round(100 * powers[i]! / total)}%`).join(' ') : '—' });
  }
  if (active.has('loudness')) rows.push({ key: 'loudness', text: `M ${fmt(at(s.momentaryLufs))} · S ${fmt(at(s.shortTermLufs))} LUFS` });
  if (active.has('centroid')) rows.push({ key: 'centroid', text: `centroid ${formatHz(at(s.centroidHz))}` });
  if (active.has('harmonicity')) rows.push({ key: 'harmonicity', text: `H ${fmt(at(s.harmonicity), 2)} · flatness ${fmt(at(s.flatnessDb), 1, ' dB')}` });
  if (active.has('rhythm')) rows.push({ key: 'rhythm', text: `novelty ${fmt(at(s.rhythmicNovelty), 2)} · ${fmt(at(s.onsetDensity), 1)} onsets/s · clarity ${fmt(at(s.pulseClarity), 2)}` });
  if (active.has('beats')) rows.push({ key: 'beats', text: `${fmt(at(s.beatBpm) ?? at(s.localBpm), 0)} BPM local` });
  if (active.has('zones') || active.has('timbre')) {
    const zone = doc.zones.find((z) => timeS >= z.start && timeS < z.end);
    const novelty = sampleAt(doc.timbreTrajectory.novelty, doc.timbreTrajectory.hopS, timeS);
    rows.push({ key: active.has('zones') ? 'zones' : 'timbre', text: `zone ${zone?.label ?? '—'} · timbral novelty ${fmt(novelty, 2)}` });
  }
  return rows;
}
