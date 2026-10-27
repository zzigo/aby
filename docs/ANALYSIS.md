# Audio analysis

Phase 2 slice: deterministic, interpretable descriptors for library assets and for
ephemeral captures of streamed audio, shown as toggleable layers over the waveform.

## Components

```text
services/audio-analysis        Python 3.12 · Essentia 2.1b6 · NumPy/SciPy · ffmpeg (CLI: aby-audio-analysis)
apps/web/src/lib/server/audio-analysis.ts     uv runner, one-at-a-time slot, asset jobs, Wasabi artifact
apps/web/src/lib/server/analysis-captures.ts  ephemeral captures on local disk with TTL
apps/web/src/lib/analysis/                    shared types, canvas layers, recorder, client polling
apps/web/src/lib/components/Analysis*.svelte  canvas overlay, layer bar, summary
apps/web/src/routes/analysis/+page.svelte     capture page (browser REC from BlackHole, upload, viewer)
scripts/capture-blackhole.ts                  CLI capture via ffmpeg/avfoundation (skill: .claude/skills/blackhole-capture)
```

Library assets: `POST /api/assets/:id/analysis` starts a run (202), `GET` returns
`missing | running | failed | ready`. The full document is stored at
`aby/_analysis/<asset>/<sha256>/audio-analysis-v1.json`; `aby.analysis` keeps the scalar
summary (tool `aby-audio-analysis`) and `aby.jobs` the idempotent job row. A changed
checksum invalidates the analysis automatically.

YouTube: `POST /api/analysis/captures/youtube` with `{ url, label? }` downloads the audio of a
single video on the server with yt-dlp (no playlists, no live streams, duration and size
bounded) into a capture, then analyses it. The label defaults to the video title.

Player: views are COVER · WAVEFORM · ANALYSIS. WAVEFORM keeps the PNG waveform with the layer
overlay; ANALYSIS draws the analysis waveform with the layers, the layer bar and the summary.

Captures: `POST /api/analysis/captures?label=…&source=browser|blackhole-cli|upload` with
the raw audio body; `GET /api/analysis/captures[/:id]`, `GET …/:id/audio` (byte ranges),
`DELETE …/:id`. They live under `ABY_ANALYSIS_CAPTURE_DIR` (default `$TMPDIR/aby-analysis-captures`)
and are pruned after `ABY_ANALYSIS_CAPTURE_TTL_HOURS`. They never touch Wasabi or the catalogue.

## Descriptors (schema `aby.audio-analysis` v1)

STFT: Hann window, N = 2048, hop 512 at 44.1 kHz (mid = (L+R)/2). Series are resampled to
a 10 Hz timeline; timbre uses 0.5 s windows.

| Layer | Descriptor | Definition |
|---|---|---|
| 1 BAL | band levels | $L_b(t)=10\log_{10}\big(\tfrac{4}{N\sum w^2}\sum_{k\in b}|X(t,k)|^2\big)$, sine-referenced dBFS; bands 20–60, 60–120, 120–250, 250–500, 500–2k, 2–6k, 6–20k Hz. Summary: mean over active frames, also relative to the band total, plus a third-octave LTAS |
| 2 LUF | loudness | ffmpeg `ebur128` (ITU-R BS.1770-4, EBU Tech 3341/3342): integrated I, LRA, sample peak, true peak (4× oversampled), M (400 ms) and S (3 s) every 100 ms; PLR = TP − I |
| 3 CEN | centroid | $C(t)=\sum_k f_k|X|/\sum_k|X|$, energy-weighted statistics |
| 4 HAR | harmonicity | median-filter HPSS (Fitzgerald 2010), $H(t)=\sum_k M_h|X|^2/\sum_k|X|^2$ over 50 Hz–10 kHz, $M_h=\tilde H^2/(\tilde H^2+\tilde P^2)$; spectral flatness alongside |
| 5 RHY | rhythmic change | SuperFlux-style onset strength; windowed autocorrelation tempogram (8 s, hop 0.5 s); Foote novelty on the tempogram self-similarity; onset density (onsets/s over 2 s); pulse clarity |
| 6 BPM | beats | Beat This! (optional `neural` extra) → Essentia RhythmExtractor2013 multifeature → Ellis DP fallback; local BPM from inter-beat intervals |
| 7 ZON | timbral zones | MFCC 1–20 + log centroid + flatness, z-scored; multiscale Foote novelty (4 s and 8 s kernels), adaptive peak picking (min 6 s); Ward clustering of segments, k by silhouette with parsimony → labels A, B, C… |
| 8 TMB | timbral trajectory | first three principal components of the timbre features mapped to RGB |

Validation (pytest, `services/audio-analysis/tests`): EBU Tech 3341 case 1 reads -23.0 LUFS;
a 40 Hz sine lands in the sub band at its calibrated level; a 1 kHz sine gives a 1 kHz
centroid; harmonic tone vs noise separates in harmonicity; a 120 BPM click track is
tracked; noise→tone→noise yields boundaries at 20 s and 40 s with labels A B A; a 90→150 BPM
change peaks the rhythmic novelty at the change.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ABY_ANALYZER_UV_PATH` | `uv` | uv binary that runs the analyzer |
| `ABY_ANALYZER_PROJECT` | auto (`services/audio-analysis`) | analyzer project path |
| `ABY_ANALYZER_BEATS` | `auto` | `beat-this`, `essentia`, `dp` |
| `ABY_ANALYZER_TIMEOUT_MS` | 1 200 000 | per run |
| `ABY_ANALYZER_CONCURRENCY` | 1 | parallel runs |
| `ABY_ANALYSIS_CAPTURE_DIR` | `$TMPDIR/aby-analysis-captures` | capture storage |
| `ABY_ANALYSIS_CAPTURE_TTL_HOURS` | 24 | capture lifetime |
| `ABY_ANALYSIS_CAPTURE_MAX_BYTES` | 500 MB | per upload |
| `ABY_CAPTURE_TOKEN`, `ABY_CAPTURE_OWNER_ID` | unset | bearer token for the CLI capture skill, mapped to one owner |
| `ABY_YTDLP_PATH` | `yt-dlp` | yt-dlp binary for YouTube links |
| `ABY_YTDLP_COOKIES` | unset | Netscape cookies file, often needed from datacenter IPs |
| `ABY_YTDLP_MAX_DURATION_S` | 3600 | longest video accepted |
| `ABY_YTDLP_TIMEOUT_MS` | 600 000 | per download |
| `BODY_SIZE_LIMIT` (adapter-node) | 512K | must be raised in production, e.g. `600M`, for capture uploads |

Setup: `bun run analysis:setup` (uv sync, downloads Essentia), `bun run analysis:test`.
Essentia 2.1b6.dev1389 ships wheels for macOS 15 arm64 and Linux x86_64 (cp39–cp313). On
other platforms (e.g. Linux aarch64) the analyzer still runs and falls back to its own beat
tracker; every other descriptor is NumPy/SciPy/ffmpeg.

## Known limits

- Captures of streams measure what the player outputs: app volume and platform
  normalisation change LUFS and peaks. See the capture skill for the checklist.
- YouTube downloads go against YouTube's terms of service and are often refused from
  datacenter IPs ("Sign in to confirm you're not a bot"); a cookies file from a logged-in
  browser session usually unblocks it. Recent yt-dlp also needs a JavaScript runtime (deno)
  for YouTube. Spotify has no equivalent path (DRM).
- Analysis runs in-process (bounded to one run at a time); a persistent queue is the
  Phase 2 worker item in the roadmap. A restart forgets a running job; POST again.
- Timbral zones are unsupervised and descriptor-based; they mark changes of spectral
  envelope, not musical form. Learned embeddings (MERT, CLAP) belong to Phase 3.
