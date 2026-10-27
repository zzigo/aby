import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { analyzerArgs, audioAnalysisArtifactKey, resolveAnalyzerProject } from '../src/lib/server/audio-analysis';
import { createCapture, deleteCapture, getCapture, listCaptures, normalizeYoutubeUrl, pruneExpiredCaptures } from '../src/lib/server/analysis-captures';
import { MemoryAbyRepository } from '../src/lib/server/repository';
import { ANALYSIS_LAYERS, readoutAt } from '../src/lib/analysis/layers';
import { isAudioAnalysisDocument, summarizeDocument, type AudioAnalysisDocument } from '../src/lib/analysis/types';
import { encodeWavFloat32 } from '../src/lib/analysis/recorder';

const repoRoot = resolve(import.meta.dir, '..', '..', '..');
let captureDir = '';
const savedEnv = { ...process.env };

beforeAll(async () => {
  captureDir = await mkdtemp(join(tmpdir(), 'aby-capture-test-'));
  process.env.ABY_ANALYSIS_CAPTURE_DIR = captureDir;
  if (!process.env.ABY_ANALYZER_E2E) process.env.ABY_ANALYZER_UV_PATH = join(captureDir, 'missing-uv');
});

afterAll(async () => {
  process.env = savedEnv;
  await rm(captureDir, { recursive: true, force: true });
});

function bodyOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs: number): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() - started > timeoutMs) return value;
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
}

function sineWav(seconds: number, frequency: number, peak: number): Blob {
  const sampleRate = 44_100;
  const frames = Math.round(seconds * sampleRate);
  const channel = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) channel[i] = peak * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  return encodeWavFloat32([[channel, channel]], frames, sampleRate);
}

describe('audio analysis runner', () => {
  test('artifacts are checksum-bound JSON documents below aby/_analysis', () => {
    expect(audioAnalysisArtifactKey({ id: 'asset', checksumSha256: 'f'.repeat(64) }))
      .toBe(`aby/_analysis/asset/${'f'.repeat(64)}/audio-analysis-v1.json`);
  });

  test('finds services/audio-analysis from apps/web and from the repo root', () => {
    const expected = join(repoRoot, 'services', 'audio-analysis');
    expect(resolveAnalyzerProject({ ABY_ANALYZER_PROJECT: undefined }, join(repoRoot, 'apps', 'web'))).toBe(expected);
    expect(resolveAnalyzerProject({ ABY_ANALYZER_PROJECT: undefined }, repoRoot)).toBe(expected);
    expect(resolveAnalyzerProject({ ABY_ANALYZER_PROJECT: '/opt/analyzer' }, '/')).toBe('/opt/analyzer');
  });

  test('passes the configured media tools and beat backend to the CLI', () => {
    const args = analyzerArgs('/srv/analyzer', '/tmp/in', '/tmp/out.json', { FFMPEG_PATH: '/usr/bin/ffmpeg', FFPROBE_PATH: 'ffprobe', ABY_ANALYZER_BEATS: 'essentia' });
    expect(args.slice(0, 5)).toEqual(['run', '--project', '/srv/analyzer', '--quiet', 'aby-audio-analysis']);
    expect(args).toContain('/usr/bin/ffmpeg');
    expect(args[args.indexOf('--beats') + 1]).toBe('essentia');
  });
});

describe('float WAV encoder', () => {
  test('writes an IEEE float RIFF header and keeps samples above full scale', async () => {
    const wav = encodeWavFloat32([[new Float32Array([1.25, -0.5]), new Float32Array([0, 0])]], 2, 48_000);
    const view = new DataView(await wav.arrayBuffer());
    expect(view.getUint16(20, true)).toBe(3);
    expect(view.getUint32(24, true)).toBe(48_000);
    expect(view.getFloat32(44, true)).toBeCloseTo(1.25);
    expect(wav.size).toBe(44 + 2 * 2 * 4);
  });
});

describe('ephemeral captures', () => {
  test('store audio per owner, record analyzer failures and delete on request', async () => {
    const wav = new Uint8Array(await sineWav(1, 440, 0.5).arrayBuffer());
    const capture = await createCapture('owner-a', { label: 'test tone', source: 'browser', contentType: 'audio/wav', body: bodyOf(wav) });
    expect(capture.status).toBe('analyzing');
    expect(capture).not.toHaveProperty('ownerId');
    expect((await listCaptures('owner-b'))).toHaveLength(0);
    await expect(getCapture('owner-b', capture.id)).rejects.toThrow('Capture not found');

    if (!process.env.ABY_ANALYZER_E2E) {
      const settled = await waitFor(() => getCapture('owner-a', capture.id), (value) => value.capture.status !== 'analyzing', 10_000);
      expect(settled.capture.status).toBe('failed');
      expect(settled.capture.error).toContain('missing-uv');
    }
    await deleteCapture('owner-a', capture.id);
    expect(await listCaptures('owner-a')).toHaveLength(0);
  });

  test('reject empty bodies and path-like identifiers', async () => {
    await expect(createCapture('owner-a', { label: '', source: 'upload', contentType: 'audio/wav', body: bodyOf(new Uint8Array(10)) })).rejects.toThrow('no audio');
    await expect(getCapture('owner-a', '../../etc')).rejects.toThrow('Capture not found');
  });

  test('prune removes expired captures', async () => {
    const wav = new Uint8Array(await sineWav(1, 220, 0.5).arrayBuffer());
    const capture = await createCapture('owner-c', { label: 'old', source: 'upload', contentType: 'audio/wav', body: bodyOf(wav) });
    await waitFor(() => getCapture('owner-c', capture.id), (value) => value.capture.status !== 'analyzing', process.env.ABY_ANALYZER_E2E ? 120_000 : 10_000);
    const metaPath = join(captureDir, capture.id, 'meta.json');
    const meta = JSON.parse(await readFile(metaPath, 'utf8'));
    await writeFile(metaPath, JSON.stringify({ ...meta, expiresAt: new Date(Date.now() - 1000).toISOString() }));
    expect(await pruneExpiredCaptures()).toBe(1);
    expect(await listCaptures('owner-c')).toHaveLength(0);
  }, 130_000);

  test.if(Boolean(process.env.ABY_ANALYZER_E2E))('end to end: the Python analyzer produces a v1 document', async () => {
    const wav = new Uint8Array(await sineWav(8, 997, 10 ** (-23 / 20)).arrayBuffer());
    const capture = await createCapture('owner-e2e', { label: 'EBU', source: 'upload', contentType: 'audio/wav', body: bodyOf(wav) });
    const result = await waitFor(() => getCapture('owner-e2e', capture.id), (value) => value.capture.status !== 'analyzing', 180_000);
    expect(result.capture.status).toBe('ready');
    expect(isAudioAnalysisDocument(result.analysis)).toBe(true);
    expect(result.analysis!.summary.loudness.integratedLufs).toBeCloseTo(-23, 0);
    expect(result.capture.summary?.durationS).toBeCloseTo(8, 0);
  }, 200_000);
});

describe('YouTube links', () => {
  test('normalise watch, short, shorts and music links to one canonical URL', () => {
    const canonical = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    expect(normalizeYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42')).toBe(canonical);
    expect(normalizeYoutubeUrl(' https://youtu.be/dQw4w9WgXcQ?si=abc ')).toBe(canonical);
    expect(normalizeYoutubeUrl('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe(canonical);
    expect(normalizeYoutubeUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(canonical);
  });

  test('reject other hosts, playlists without a video and malformed ids', () => {
    expect(() => normalizeYoutubeUrl('https://vimeo.com/123')).toThrow('Only youtube.com');
    expect(() => normalizeYoutubeUrl('https://www.youtube.com/playlist?list=PL123')).toThrow('video id');
    expect(() => normalizeYoutubeUrl('https://www.youtube.com/watch?v=--option')).toThrow('video id');
    expect(() => normalizeYoutubeUrl('file:///etc/passwd')).toThrow('YouTube');
  });
});

describe('derived analyses in the memory repository', () => {
  test('are bound to the asset checksum', async () => {
    const repository = new MemoryAbyRepository();
    const asset = { id: 'asset-1', ownerId: 'owner', checksumSha256: 'a'.repeat(64) } as Parameters<MemoryAbyRepository['saveDerivedAnalysis']>[1];
    (repository as unknown as { getAsset: (o: string, id: string) => Promise<unknown> }).getAsset = async (_o, id) => (id === asset.id ? asset : null);
    await repository.saveDerivedAnalysis('owner', asset, {
      tool: 'aby-audio-analysis', toolVersion: '0.1.0', analysisKey: 'audio-analysis-v1', parameters: {},
      summary: { ok: true }, artifactObjectKey: 'aby/_analysis/x.json', reviewState: 'candidate'
    });
    expect((await repository.getDerivedAnalysis('owner', 'asset-1', 'aby-audio-analysis'))?.artifactObjectKey).toBe('aby/_analysis/x.json');
    expect(await repository.getDerivedAnalysis('owner', 'asset-1', 'other-tool')).toBeNull();
    asset.checksumSha256 = 'b'.repeat(64);
    expect(await repository.getDerivedAnalysis('owner', 'asset-1', 'aby-audio-analysis')).toBeNull();
  });
});

describe('layer readout', () => {
  const series = (value: number | null, length = 10) => new Array(length).fill(value);
  const doc = {
    schema: 'aby.audio-analysis', version: 1,
    analyzer: { name: 'aby-audio-analysis', version: '0.1.0', python: '3.12', essentia: null, beatBackend: 'dp-ellis2007', parameters: {}, elapsedS: 1, notes: [] },
    source: { durationS: 1, sampleRate: 44_100, channels: 2, codec: 'pcm_f32le' },
    summary: {
      loudness: { integratedLufs: -14, truePeakDbtp: -1, samplePeakDbfs: -1.2, plrDb: 13, lraLu: 5, lraLowLufs: -20, lraHighLufs: -12, maxMomentaryLufs: -10, maxShortTermLufs: -12 },
      tonalBalance: { bands: [], thirdOctave: { centersHz: [], relativeDb: [] } },
      centroidHz: { mean: 1500, median: 1400, std: 200, p10: 900, p90: 2100 },
      harmonicity: { mean: 0.7, median: 0.7, std: 0.1, p10: 0.5, p90: 0.8 },
      flatnessDb: { mean: -20, median: -20, std: 2, p10: -23, p90: -17 },
      rhythm: { bpm: 120, bpmConfidence: null, beatCount: 2, onsetRate: 2, pulseClarity: 0.5, tempoStabilityBpm: 1, rhythmicChange: 0.2 },
      timbre: { zoneCount: 1, segmentCount: 1, silhouette: null }
    },
    events: { beats: [0.25, 0.75], downbeats: [], onsets: [], timbreBoundaries: [] },
    zones: [{ start: 0, end: 1, label: 'A', centroidHz: 1500, harmonicity: 0.7, flatnessDb: -20, levelDbfs: -15, bandsRelativeDb: {} }],
    timeline: {
      hopS: 0.1, length: 10,
      series: {
        rmsDbfs: series(-15), momentaryLufs: series(-13.5), shortTermLufs: series(-14), centroidHz: series(1500), harmonicity: series(0.7), flatnessDb: series(-20),
        onsetStrength: series(0.1), onsetDensity: series(2), localBpm: series(120), beatBpm: series(null), pulseClarity: series(0.5), rhythmicNovelty: series(0.2),
        bandsDbfs: { sub: series(-40), bass: series(-30), lowMid: series(-20), mid: series(-20), upperMid: series(-20), presence: series(-30), air: series(-40) }
      }
    },
    timbreTrajectory: { hopS: 0.5, novelty: series(0.1, 2), color: [[0.5, 0.5, 0.5], [0.5, 0.5, 0.5]] },
    waveform: { points: 2, min: [-0.5, -0.5], max: [0.5, 0.5] }
  } as unknown as AudioAnalysisDocument;

  test('reports only the active layers, with units', () => {
    expect(isAudioAnalysisDocument(doc)).toBe(true);
    const rows = readoutAt(doc, 0.35, new Set(['loudness', 'centroid', 'zones']));
    expect(rows.map((row) => row.key)).toEqual(['loudness', 'centroid', 'zones']);
    expect(rows[0]!.text).toBe('M -13.5 · S -14.0 LUFS');
    expect(rows[1]!.text).toBe('centroid 1.50 kHz');
    expect(rows[2]!.text).toContain('zone A');
    expect(summarizeDocument(doc).durationS).toBe(1);
  });

  test('assigns hotkeys 1–8 continuously', () => {
    expect(ANALYSIS_LAYERS.map((layer) => layer.hotkey).join('')).toBe('12345678');
  });
});
