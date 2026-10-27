/** Client/server contract for documents produced by services/audio-analysis (schema aby.audio-analysis v1). */

export type Series = Array<number | null>;

export const TONAL_BAND_KEYS = ['sub', 'bass', 'lowMid', 'mid', 'upperMid', 'presence', 'air'] as const;
export type TonalBandKey = (typeof TONAL_BAND_KEYS)[number];

export interface DistributionStats {
  mean: number | null;
  median: number | null;
  std: number | null;
  p10: number | null;
  p90: number | null;
}

export interface TimbreZone {
  start: number;
  end: number;
  label: string;
  centroidHz: number | null;
  harmonicity: number | null;
  flatnessDb: number | null;
  levelDbfs: number | null;
  bandsRelativeDb: Record<TonalBandKey, number | null>;
}

export interface AudioAnalysisDocument {
  schema: 'aby.audio-analysis';
  version: 1;
  analyzer: {
    name: string;
    version: string;
    python: string;
    essentia: string | null;
    beatBackend: string;
    parameters: Record<string, number>;
    elapsedS: number;
    notes: string[];
  };
  source: { durationS: number; sampleRate: number | null; channels: number | null; codec: string | null };
  summary: {
    loudness: {
      integratedLufs: number | null;
      truePeakDbtp: number | null;
      samplePeakDbfs: number | null;
      plrDb: number | null;
      lraLu: number | null;
      lraLowLufs: number | null;
      lraHighLufs: number | null;
      maxMomentaryLufs: number | null;
      maxShortTermLufs: number | null;
    };
    tonalBalance: {
      bands: Array<{ key: TonalBandKey; label: string; loHz: number; hiHz: number; levelDbfs: number | null; relativeDb: number | null }>;
      thirdOctave: { centersHz: number[]; relativeDb: Series };
    };
    centroidHz: DistributionStats;
    harmonicity: DistributionStats;
    flatnessDb: DistributionStats;
    rhythm: {
      bpm: number | null;
      bpmConfidence: number | null;
      beatCount: number;
      onsetRate: number | null;
      pulseClarity: number | null;
      tempoStabilityBpm: number | null;
      rhythmicChange: number | null;
    };
    timbre: { zoneCount: number; segmentCount: number; silhouette: number | null };
  };
  events: { beats: number[]; downbeats: number[]; onsets: number[]; timbreBoundaries: number[] };
  zones: TimbreZone[];
  timeline: {
    hopS: number;
    length: number;
    series: {
      rmsDbfs: Series;
      momentaryLufs: Series;
      shortTermLufs: Series;
      bandsDbfs: Record<TonalBandKey, Series>;
      centroidHz: Series;
      harmonicity: Series;
      flatnessDb: Series;
      onsetStrength: Series;
      onsetDensity: Series;
      localBpm: Series;
      beatBpm: Series;
      pulseClarity: Series;
      rhythmicNovelty: Series;
    };
  };
  timbreTrajectory: { hopS: number; novelty: Series; color: number[][] };
  waveform: { points: number; min: Series; max: Series };
}

/** Compact scalar summary persisted in aby.analysis.summary (the full document lives in Wasabi). */
export type AudioAnalysisSummary = AudioAnalysisDocument['summary'] & {
  durationS: number;
  analyzer: Pick<AudioAnalysisDocument['analyzer'], 'version' | 'essentia' | 'beatBackend'>;
};

export type AnalysisState =
  | { state: 'missing' }
  | { state: 'running'; startedAt: string }
  | { state: 'failed'; error: string; finishedAt: string }
  | { state: 'ready'; analysis: AudioAnalysisDocument; createdAt: string };

export interface AnalysisCapture {
  id: string;
  label: string;
  source: 'blackhole-cli' | 'browser' | 'upload' | 'youtube';
  sourceUrl?: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string;
  status: 'downloading' | 'analyzing' | 'ready' | 'failed';
  error?: string;
  durationS?: number;
  summary?: AudioAnalysisSummary;
}

export function summarizeDocument(document: AudioAnalysisDocument): AudioAnalysisSummary {
  return {
    ...document.summary,
    durationS: document.source.durationS,
    analyzer: { version: document.analyzer.version, essentia: document.analyzer.essentia, beatBackend: document.analyzer.beatBackend }
  };
}

export function isAudioAnalysisDocument(value: unknown): value is AudioAnalysisDocument {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<AudioAnalysisDocument>;
  return candidate.schema === 'aby.audio-analysis' && candidate.version === 1
    && typeof candidate.source?.durationS === 'number'
    && Array.isArray(candidate.timeline?.series?.centroidHz)
    && Array.isArray(candidate.waveform?.max);
}
