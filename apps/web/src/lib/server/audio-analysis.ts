import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Asset } from '@zztt/aby-domain';
import { isAudioAnalysisDocument, summarizeDocument, type AnalysisState, type AudioAnalysisDocument } from '../analysis/types';
import { AbyError } from './errors';
import { readConfig, type AbyConfig } from './config';
import { log } from './logger';
import type { AbyRepository } from './repository';
import { downloadWasabiObject, readWasabiArtifactText, uploadWasabiArtifact } from './storage';

export const AUDIO_ANALYSIS_TOOL = 'aby-audio-analysis';
export const AUDIO_ANALYSIS_KEY = 'audio-analysis-v1';
const ANALYZER_PACKAGE = join('services', 'audio-analysis');

export function audioAnalysisArtifactKey(asset: Pick<Asset, 'id' | 'checksumSha256'>): string {
  return `aby/_analysis/${asset.id}/${asset.checksumSha256}/${AUDIO_ANALYSIS_KEY}.json`;
}

/** Finds services/audio-analysis from the repo root (production) or apps/web (vite dev). */
export function resolveAnalyzerProject(config: Pick<AbyConfig, 'ABY_ANALYZER_PROJECT'>, cwd = process.cwd()): string {
  if (config.ABY_ANALYZER_PROJECT) return resolve(config.ABY_ANALYZER_PROJECT);
  let directory = resolve(cwd);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(directory, ANALYZER_PACKAGE);
    if (existsSync(join(candidate, 'pyproject.toml'))) return candidate;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new AbyError('analyzer_not_found', 'services/audio-analysis was not found; set ABY_ANALYZER_PROJECT', 503);
}

export function analyzerArgs(project: string, inputPath: string, outputPath: string, config: Pick<AbyConfig, 'FFMPEG_PATH' | 'FFPROBE_PATH' | 'ABY_ANALYZER_BEATS'>): string[] {
  return [
    'run', '--project', project, '--quiet', 'aby-audio-analysis', inputPath,
    '--output', outputPath, '--ffmpeg', config.FFMPEG_PATH, '--ffprobe', config.FFPROBE_PATH,
    '--beats', config.ABY_ANALYZER_BEATS
  ];
}

let running = 0;
const waiting: Array<() => void> = [];

/** The analyzer is CPU-bound; one run at a time keeps the web process responsive. */
async function withAnalyzerSlot<T>(task: () => Promise<T>): Promise<T> {
  const limit = readConfig().ABY_ANALYZER_CONCURRENCY;
  if (running >= limit) await new Promise<void>((release) => waiting.push(release));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export async function runAnalyzer(inputPath: string, outputPath: string): Promise<AudioAnalysisDocument> {
  const config = readConfig();
  const project = resolveAnalyzerProject(config);
  return withAnalyzerSlot(() => new Promise<AudioAnalysisDocument>((resolvePromise, reject) => {
    const child = spawn(config.ABY_ANALYZER_UV_PATH, analyzerArgs(project, inputPath, outputPath, config), {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, UV_NO_PROGRESS: '1' }
    });
    let stderr = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), config.ABY_ANALYZER_TIMEOUT_MS);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-6_000); });
    child.on('error', (error) => {
      clearTimeout(timeout);
      reject(new AbyError('analyzer_unavailable', `Could not start ${config.ABY_ANALYZER_UV_PATH}: ${error.message}`, 503));
    });
    child.on('close', async (code, signal) => {
      clearTimeout(timeout);
      if (code !== 0) {
        const detail = stderr.split('\n').filter((line) => line.trim() && !line.includes('MusicExtractorSVM')).slice(-4).join(' · ');
        reject(new AbyError('analysis_failed', `Analyzer exited (${signal ?? code}): ${detail || 'no output'}`, 502));
        return;
      }
      try {
        const document: unknown = JSON.parse(await readFile(outputPath, 'utf8'));
        if (!isAudioAnalysisDocument(document)) throw new Error('unexpected schema');
        resolvePromise(document);
      } catch (error) {
        reject(new AbyError('analysis_invalid', `Analyzer output is not a v1 document: ${error instanceof Error ? error.message : error}`, 502));
      }
    });
  }));
}

const inflight = new Map<string, { startedAt: string }>();
const failures = new Map<string, { error: string; finishedAt: string }>();
const documents = new Map<string, AudioAnalysisDocument>();
const DOCUMENT_CACHE_SIZE = 12;

function remember(key: string, document: AudioAnalysisDocument) {
  documents.delete(key);
  documents.set(key, document);
  while (documents.size > DOCUMENT_CACHE_SIZE) documents.delete(documents.keys().next().value!);
}

function jobKey(ownerId: string, asset: Asset) {
  return `${ownerId}:${asset.id}:${asset.checksumSha256}`;
}

export async function audioAnalysisState(ownerId: string, asset: Asset, repository: AbyRepository): Promise<AnalysisState> {
  const key = jobKey(ownerId, asset);
  const running = inflight.get(key);
  if (running) return { state: 'running', startedAt: running.startedAt };
  const record = await repository.getDerivedAnalysis(ownerId, asset.id, AUDIO_ANALYSIS_TOOL);
  if (record) {
    let document = documents.get(record.artifactObjectKey);
    if (!document) {
      const parsed: unknown = JSON.parse(await readWasabiArtifactText(record.artifactObjectKey));
      if (!isAudioAnalysisDocument(parsed)) throw new AbyError('analysis_invalid', 'Stored analysis artifact has an unknown schema', 502);
      document = parsed;
      remember(record.artifactObjectKey, document);
    }
    return { state: 'ready', analysis: document, createdAt: record.createdAt };
  }
  const failure = failures.get(key);
  return failure ? { state: 'failed', ...failure } : { state: 'missing' };
}

async function analyzeAsset(ownerId: string, asset: Asset, repository: AbyRepository) {
  const directory = await mkdtemp(join(tmpdir(), 'aby-audio-analysis-'));
  try {
    const input = join(directory, 'asset');
    const output = join(directory, 'analysis.json');
    await downloadWasabiObject(asset.objectKey, input);
    const document = await runAnalyzer(input, output);
    const artifactObjectKey = audioAnalysisArtifactKey(asset);
    await writeFile(output, JSON.stringify(document));
    await uploadWasabiArtifact(artifactObjectKey, output, 'application/json');
    await repository.saveDerivedAnalysis(ownerId, asset, {
      tool: AUDIO_ANALYSIS_TOOL,
      toolVersion: `${document.analyzer.version}+essentia-${document.analyzer.essentia ?? 'none'}`,
      analysisKey: AUDIO_ANALYSIS_KEY,
      parameters: { ...document.analyzer.parameters, beatBackend: document.analyzer.beatBackend },
      summary: summarizeDocument(document),
      artifactObjectKey,
      reviewState: 'candidate'
    });
    remember(artifactObjectKey, document);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Starts (or joins) the analysis of one canonical asset; the caller polls audioAnalysisState. */
export function startAssetAnalysis(ownerId: string, asset: Asset, repository: AbyRepository): AnalysisState {
  if (asset.ownerId !== ownerId) throw new AbyError('asset_not_found', 'Asset not found', 404);
  if (asset.provider === 'local-fixture') throw new AbyError('fixture_analysis_unavailable', 'Fixture analysis is not persisted', 400);
  const key = jobKey(ownerId, asset);
  const existing = inflight.get(key);
  if (existing) return { state: 'running', startedAt: existing.startedAt };
  const startedAt = new Date().toISOString();
  inflight.set(key, { startedAt });
  failures.delete(key);
  void analyzeAsset(ownerId, asset, repository)
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      failures.set(key, { error: message, finishedAt: new Date().toISOString() });
      log('warn', 'asset.audio_analysis', { assetId: asset.id, error });
    })
    .finally(() => inflight.delete(key));
  return { state: 'running', startedAt };
}
