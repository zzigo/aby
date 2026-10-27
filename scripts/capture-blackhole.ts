#!/usr/bin/env bun
/**
 * Records system audio routed through BlackHole 16ch (Spotify, YouTube, any app) and
 * analyses it, either by uploading to Aby's ephemeral captures or locally with uv.
 *
 *   bun run capture -- --label "Artist – Title" [--duration 240] [--until-silence 4]
 *                      [--switch-output "Aby Capture"] [--local] [--keep] [--url URL]
 *
 * Requires macOS, ffmpeg with avfoundation, BlackHole 16ch, and either a running Aby
 * (ABY_URL, ABY_CAPTURE_TOKEN for an authenticated instance) or uv for --local.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dir, '..');
const { values: args } = parseArgs({
  options: {
    label: { type: 'string', default: '' },
    duration: { type: 'string' },
    'until-silence': { type: 'string' },
    'switch-output': { type: 'string' },
    device: { type: 'string', default: 'BlackHole 16ch' },
    channels: { type: 'string', default: '1,2' },
    local: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    url: { type: 'string', default: process.env.ABY_URL ?? 'http://localhost:5173' },
    ffmpeg: { type: 'string', default: process.env.FFMPEG_PATH ?? 'ffmpeg' },
    list: { type: 'boolean', default: false }
  }
});

function fail(message: string): never {
  console.error(`capture: ${message}`);
  process.exit(1);
}

function run(binary: string, argv: string[]) {
  return spawnSync(binary, argv, { encoding: 'utf8' });
}

/** Parses `ffmpeg -f avfoundation -list_devices true -i ""` (the list goes to stderr). */
function audioDevices(stderr: string): Array<{ index: number; name: string }> {
  const lines = stderr.split('\n');
  const start = lines.findIndex((line) => line.includes('AVFoundation audio devices'));
  if (start < 0) return [];
  return lines.slice(start + 1)
    .map((line) => /\]\s\[(\d+)\]\s(.+)$/.exec(line))
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => ({ index: Number(match[1]), name: match[2]!.trim() }));
}

if (process.platform !== 'darwin') fail('BlackHole capture runs on macOS only');
if (run(args.ffmpeg, ['-version']).status !== 0) fail(`ffmpeg not found (${args.ffmpeg}); brew install ffmpeg`);

const listing = run(args.ffmpeg, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']);
const devices = audioDevices(listing.stderr);
if (args.list) {
  for (const device of devices) console.log(`[${device.index}] ${device.name}`);
  process.exit(0);
}
const device = devices.find((candidate) => candidate.name.toLowerCase() === args.device!.toLowerCase());
if (!device) fail(`input "${args.device}" not found. Available: ${devices.map((d) => d.name).join(', ') || 'none'}`);

const [left, right] = args.channels!.split(',').map((value) => Number(value) - 1);
if (!Number.isInteger(left) || !Number.isInteger(right) || left! < 0 || right! < 0) fail('--channels expects two 1-based channel numbers, e.g. 1,2');

let previousOutput: string | null = null;
if (args['switch-output']) {
  const switcher = run('SwitchAudioSource', ['-c', '-t', 'output']);
  if (switcher.status !== 0) fail('--switch-output needs SwitchAudioSource (brew install switchaudio-osx)');
  previousOutput = switcher.stdout.trim();
  if (run('SwitchAudioSource', ['-s', args['switch-output'], '-t', 'output']).status !== 0) fail(`output device "${args['switch-output']}" not found`);
  console.error(`capture: output → ${args['switch-output']} (was ${previousOutput})`);
}

function restoreOutput() {
  if (previousOutput) run('SwitchAudioSource', ['-s', previousOutput, '-t', 'output']);
  previousOutput = null;
}

const directory = join(root, 'tmp', 'captures');
mkdirSync(directory, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const rawPath = join(directory, `${stamp}.raw.wav`);
const finalPath = join(directory, `${stamp}.wav`);

// 32-bit float keeps inter-sample overs of decoded lossy streams instead of clipping them.
const filters = [`pan=stereo|c0=c${left}|c1=c${right}`];
const silenceSeconds = args['until-silence'] ? Number(args['until-silence']) : null;
if (silenceSeconds) filters.push(`silencedetect=n=-60dB:d=${silenceSeconds}`);
const recordArgs = ['-hide_banner', '-nostats', '-f', 'avfoundation', '-i', `:${device.index}`, '-af', filters.join(','),
  '-ar', '48000', '-c:a', 'pcm_f32le', ...(args.duration ? ['-t', args.duration] : []), '-y', rawPath];

console.error(`capture: recording "${device.name}" channels ${args.channels}${args.duration ? ` for ${args.duration} s` : ''}${silenceSeconds ? `, stops after ${silenceSeconds} s of silence` : ''}. Ctrl-C stops.`);
const recorder = spawn(args.ffmpeg, recordArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
const startedAt = Date.now();
let heardSound = false;
const stopRecorder = () => { if (recorder.exitCode === null) recorder.stdin.write('q'); };
process.on('SIGINT', stopRecorder);
recorder.stderr.setEncoding('utf8');
recorder.stderr.on('data', (chunk: string) => {
  if (chunk.includes('silence_end')) heardSound = true;
  // Leading silence (before playback starts) does not stop the take.
  if (silenceSeconds && chunk.includes('silence_start') && (heardSound || Date.now() - startedAt > 15_000)) {
    console.error('capture: silence detected, stopping');
    stopRecorder();
  }
});
const elapsedTimer = setInterval(() => process.stderr.write(`\rcapture: ${((Date.now() - startedAt) / 1000).toFixed(0)} s `), 1000);
await new Promise<void>((done) => recorder.on('close', () => done()));
clearInterval(elapsedTimer);
process.stderr.write('\n');
process.off('SIGINT', stopRecorder);
restoreOutput();
if (!existsSync(rawPath) || statSync(rawPath).size < 48_000 * 8) fail('nothing was recorded; is the app playing through BlackHole?');

// Trim leading and trailing digital silence so durations and zones describe the music only.
const trim = 'silenceremove=start_periods=1:start_threshold=-70dB,areverse,silenceremove=start_periods=1:start_threshold=-70dB,areverse';
if (run(args.ffmpeg, ['-v', 'error', '-y', '-i', rawPath, '-af', trim, '-c:a', 'pcm_f32le', finalPath]).status !== 0) fail('trimming failed');
rmSync(rawPath, { force: true });
const sizeMb = statSync(finalPath).size / 1_048_576;
console.error(`capture: ${finalPath} (${sizeMb.toFixed(1)} MB)`);

if (args.local) {
  const output = finalPath.replace(/\.wav$/, '.analysis.json');
  const analysis = spawnSync('uv', ['run', '--project', join(root, 'services', 'audio-analysis'), '--quiet', 'aby-audio-analysis', finalPath, '-o', output, '--summary'], { stdio: 'inherit' });
  if (analysis.status !== 0) fail('local analysis failed');
  console.log(output);
  process.exit(0);
}

const headers: Record<string, string> = { 'content-type': 'audio/wav' };
if (process.env.ABY_CAPTURE_TOKEN) headers.authorization = `Bearer ${process.env.ABY_CAPTURE_TOKEN}`;
const query = new URLSearchParams({ label: args.label ?? '', source: 'blackhole-cli' });
const response = await fetch(`${args.url}/api/analysis/captures?${query}`, { method: 'POST', headers, body: readFileSync(finalPath) })
  .catch((error) => fail(`could not reach Aby at ${args.url}: ${error.message}. Use --local to analyse without the server.`));
const body = await response.json() as { capture?: { id: string }; error?: { message: string } };
if (!response.ok || !body.capture) fail(`upload refused: ${body.error?.message ?? response.status}`);
if (!args.keep) rmSync(finalPath, { force: true });

const captureUrl = `${args.url}/analysis?capture=${body.capture.id}`;
console.error(`capture: uploaded, analysing… ${captureUrl}`);
for (let attempt = 0; attempt < 200; attempt += 1) {
  await new Promise((wait) => setTimeout(wait, 3000));
  const poll = await fetch(`${args.url}/api/analysis/captures/${body.capture.id}`, { headers });
  const state = await poll.json() as { capture?: { status: string; error?: string; summary?: Record<string, any> } };
  const capture = state.capture;
  if (!capture || capture.status === 'analyzing') continue;
  if (capture.status === 'failed') fail(`analysis failed: ${capture.error}`);
  const s = capture.summary!;
  console.log([
    `I ${s.loudness.integratedLufs} LUFS · TP ${s.loudness.truePeakDbtp} dBTP · PLR ${s.loudness.plrDb} dB · LRA ${s.loudness.lraLu} LU`,
    `centroid ${Math.round(s.centroidHz.mean)} Hz · harmonicity ${s.harmonicity.mean} · ${s.rhythm.bpm} BPM · rhythmic change ${s.rhythm.rhythmicChange}`,
    `bands ${s.tonalBalance.bands.map((band: { label: string; relativeDb: number }) => `${band.label} ${band.relativeDb}`).join(' · ')}`,
    `timbral zones ${s.timbre.zoneCount} / ${s.timbre.segmentCount} segments`,
    captureUrl
  ].join('\n'));
  process.exit(0);
}
fail(`analysis still running; open ${captureUrl}`);
