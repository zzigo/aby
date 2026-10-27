# aby-audio-analysis

Deterministic descriptors for Aby: EBU R128 loudness (I, LRA, true peak, PLR), seven-band
tonal balance and third-octave LTAS, spectral centroid, HPSS harmonicity, onset/tempogram
rhythmic change, beats, and novelty-based timbral zones. Output: one JSON document,
schema `aby.audio-analysis` v1. See `docs/ANALYSIS.md` for definitions.

```bash
uv sync                                   # Python 3.12, Essentia 2.1b6.dev1389
uv run aby-audio-analysis track.flac -o analysis.json --summary
uv run --group dev pytest                 # synthetic-signal validation
uv sync --extra neural                    # optional Beat This! beat/downbeat tracker
```
