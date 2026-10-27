"""Assemble the versioned analysis document."""

from __future__ import annotations

import platform
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np

from . import SCHEMA, SCHEMA_VERSION, __version__
from .decode import decode_mono, probe
from .loudness import finish_loudness, start_loudness
from .rhythm import analyze_rhythm, essentia_available
from .spectral import N_FFT, HOP, TONAL_BANDS, active_frame_mask, extract_frame_features, third_octave_centers
from .timbre import analyze_timbre
from .timeline import bin_indices, interpolate, mean_power_db, to_json_series, weighted_mean

SAMPLE_RATE = 44_100
TIMELINE_HOP_S = 0.1
WAVEFORM_POINTS = 2048


def _round(value: float | None, digits: int = 2) -> float | None:
    return None if value is None or not np.isfinite(value) else round(float(value), digits)


def _db(value: float) -> float | None:
    return _round(10.0 * np.log10(value)) if value > 0 else None


def _waveform(signal: np.ndarray, points: int) -> dict[str, Any]:
    edges = np.linspace(0, len(signal), points + 1).astype(np.int64)
    minimum, maximum = np.zeros(points), np.zeros(points)
    for i in range(points):
        chunk = np.asarray(signal[edges[i]:max(edges[i + 1], edges[i] + 1)])
        minimum[i], maximum[i] = chunk.min(), chunk.max()
    return {"points": points, "min": to_json_series(minimum, 4), "max": to_json_series(maximum, 4)}


def _stats(values: np.ndarray, weights: np.ndarray | None = None) -> dict[str, float | None]:
    finite = np.isfinite(values)
    if weights is not None:
        finite &= weights > 0
    if not finite.any():
        return {"mean": None, "median": None, "std": None, "p10": None, "p90": None}
    data = values[finite]
    w = weights[finite] if weights is not None else None
    mean = float(np.average(data, weights=w))
    return {
        "mean": _round(mean, 3),
        "median": _round(float(np.median(data)), 3),
        "std": _round(float(np.sqrt(np.average((data - mean) ** 2, weights=w))), 3),
        "p10": _round(float(np.percentile(data, 10)), 3),
        "p90": _round(float(np.percentile(data, 90)), 3),
    }


def analyze_file(path: Path, ffmpeg: str = "ffmpeg", ffprobe: str = "ffprobe", beats: str = "auto",
                 max_duration_s: float = 3600.0) -> dict[str, Any]:
    started = time.monotonic()
    source = probe(path, ffprobe)
    loudness_process = start_loudness(path, ffmpeg, max_duration_s)
    with tempfile.TemporaryDirectory(prefix="aby-analysis-") as tmp:
        signal = decode_mono(path, ffmpeg, SAMPLE_RATE, Path(tmp), max_duration_s, channels=source.channels)
        duration = signal.duration_s
        frames = extract_frame_features(signal.samples, SAMPLE_RATE)
        rhythm = analyze_rhythm(frames.log_mel, frames.frame_rate, signal.samples, SAMPLE_RATE, backend=beats)
        waveform = _waveform(signal.samples, WAVEFORM_POINTS)
        del signal
    loudness = finish_loudness(loudness_process)

    times = frames.frame_times
    active = active_frame_mask(frames.rms)
    energy = frames.rms.astype(np.float64) ** 2
    length = max(1, int(np.ceil(duration / TIMELINE_HOP_S)))
    idx = bin_indices(times, TIMELINE_HOP_S, length)

    band_series = mean_power_db(frames.band_ms, idx, length)
    rms_series = mean_power_db(2.0 * energy, idx, length)
    centroid_series = weighted_mean(frames.centroid_hz, energy, idx, length)
    harmonicity_series = weighted_mean(frames.harmonicity, energy, idx, length)
    flatness_series = weighted_mean(frames.flatness_db, energy, idx, length)

    onset_series = np.bincount(idx, weights=rhythm.onset_envelope, minlength=length) / np.maximum(np.bincount(idx, minlength=length), 1)
    onset_series = onset_series / (np.percentile(onset_series, 99) or 1.0)
    onset_bins = bin_indices(rhythm.onset_times, TIMELINE_HOP_S, length)
    onset_counts = np.bincount(onset_bins, minlength=length).astype(float)
    density = np.convolve(onset_counts, np.ones(20) / 2.0, mode="same")  # onsets per second over 2 s

    def tempogram_series(values: np.ndarray) -> np.ndarray:
        return interpolate(rhythm.tempogram_times, values, length, TIMELINE_HOP_S) if values.size else np.full(length, np.nan)

    momentary = np.full(length, np.nan)
    short_term = np.full(length, np.nan)
    for (t, m), (_, s) in zip(loudness.momentary, loudness.short_term, strict=True):
        k = int(round(t / TIMELINE_HOP_S)) - 1
        if 0 <= k < length:
            momentary[k] = np.nan if m is None else m
            short_term[k] = np.nan if s is None else s

    timbre = analyze_timbre(frames.log_mel, frames.centroid_hz, frames.flatness_db, times, active, duration)
    zones: list[dict[str, Any]] = []
    for start, end, label in timbre.segments:
        if zones and zones[-1]["label"] == label:
            zones[-1]["end"] = end
        else:
            zones.append({"start": start, "end": end, "label": label})
    for zone in zones:
        mask = active & (times >= zone["start"]) & (times < zone["end"])
        band_power = frames.band_ms[mask].mean(axis=0) if mask.any() else np.zeros(len(TONAL_BANDS))
        total = band_power.sum()
        zone.update({
            "centroidHz": _round(float(np.average(frames.centroid_hz[mask], weights=energy[mask])) if mask.any() else None, 1),
            "harmonicity": _round(float(np.nanmean(frames.harmonicity[mask])) if mask.any() else None, 3),
            "flatnessDb": _round(float(np.nanmean(frames.flatness_db[mask])) if mask.any() else None, 2),
            "levelDbfs": _db(float(2.0 * energy[mask].mean())) if mask.any() else None,
            "bandsRelativeDb": {key: _db(float(band_power[i] / total)) if total > 0 else None
                                for i, (key, *_rest) in enumerate(TONAL_BANDS)},
        })

    band_mean = frames.band_ms[active].mean(axis=0) if active.any() else np.zeros(len(TONAL_BANDS))
    band_total = band_mean.sum()
    third_mean = frames.third_octave_ms[active].mean(axis=0) if active.any() else np.zeros(frames.third_octave_ms.shape[1])
    third_db = 10.0 * np.log10(np.maximum(third_mean, 1e-15))
    third_ref = 10.0 * np.log10(max(third_mean.sum(), 1e-15))

    beat_times = np.asarray(rhythm.beats, dtype=float)
    beat_tempo = 60.0 / np.diff(beat_times) if beat_times.size > 2 else np.empty(0)
    beat_tempo_series = (interpolate(beat_times[1:] - np.diff(beat_times) / 2, beat_tempo, length, TIMELINE_HOP_S)
                         if beat_tempo.size else np.full(length, np.nan))

    return {
        "schema": SCHEMA,
        "version": SCHEMA_VERSION,
        "analyzer": {
            "name": "aby-audio-analysis",
            "version": __version__,
            "python": platform.python_version(),
            "essentia": _essentia_version() if essentia_available() else None,
            "beatBackend": rhythm.backend,
            "parameters": {"sampleRate": SAMPLE_RATE, "nFft": N_FFT, "hop": HOP, "timelineHopS": TIMELINE_HOP_S,
                           "timbreWindowS": timbre.window_s},
            "elapsedS": round(time.monotonic() - started, 2),
            "notes": rhythm.notes,
        },
        "source": {
            "durationS": round(duration, 3),
            "sampleRate": source.sample_rate,
            "channels": source.channels,
            "codec": source.codec,
        },
        "summary": {
            "loudness": {
                "integratedLufs": _round(loudness.integrated_lufs, 1),
                "truePeakDbtp": _round(loudness.true_peak_dbtp, 1),
                "samplePeakDbfs": _round(loudness.sample_peak_dbfs, 1),
                "plrDb": _round(loudness.plr_db, 1),
                "lraLu": _round(loudness.lra_lu, 1),
                "lraLowLufs": _round(loudness.lra_low_lufs, 1),
                "lraHighLufs": _round(loudness.lra_high_lufs, 1),
                "maxMomentaryLufs": _round(float(np.nanmax(momentary)) if np.isfinite(momentary).any() else None, 1),
                "maxShortTermLufs": _round(float(np.nanmax(short_term)) if np.isfinite(short_term).any() else None, 1),
            },
            "tonalBalance": {
                "bands": [
                    {"key": key, "label": label, "loHz": lo, "hiHz": hi,
                     "levelDbfs": _db(float(band_mean[i])),
                     "relativeDb": _db(float(band_mean[i] / band_total)) if band_total > 0 else None}
                    for i, (key, label, lo, hi) in enumerate(TONAL_BANDS)
                ],
                "thirdOctave": {
                    "centersHz": [round(float(c), 1) for c in third_octave_centers()],
                    "relativeDb": to_json_series(third_db - third_ref, 2),
                },
            },
            "centroidHz": _stats(frames.centroid_hz.astype(float), energy * active),
            "harmonicity": _stats(frames.harmonicity.astype(float), energy * active),
            "flatnessDb": _stats(frames.flatness_db.astype(float), energy * active),
            "rhythm": {
                "bpm": _round(rhythm.bpm, 1),
                "bpmConfidence": _round(rhythm.bpm_confidence, 3),
                "beatCount": int(beat_times.size),
                "onsetRate": _round(rhythm.onset_rate, 2),
                "pulseClarity": _round(float(np.mean(rhythm.pulse_clarity)) if rhythm.pulse_clarity.size else None, 3),
                "tempoStabilityBpm": _round(float(np.std(beat_tempo)) if beat_tempo.size else None, 2),
                "rhythmicChange": _round(float(np.mean(rhythm.rhythmic_novelty)) if rhythm.rhythmic_novelty.size else None, 3),
            },
            "timbre": {
                "zoneCount": len({zone["label"] for zone in zones}),
                "segmentCount": len(zones),
                "silhouette": _round(timbre.silhouette, 3),
            },
        },
        "events": {
            "beats": [round(float(t), 3) for t in beat_times],
            "downbeats": [round(float(t), 3) for t in rhythm.downbeats],
            "onsets": [round(float(t), 3) for t in rhythm.onset_times],
            "timbreBoundaries": [round(float(t), 2) for t in timbre.boundaries_s],
        },
        "zones": zones,
        "timeline": {
            "hopS": TIMELINE_HOP_S,
            "length": length,
            "series": {
                "rmsDbfs": to_json_series(rms_series, 1),
                "momentaryLufs": to_json_series(momentary, 1),
                "shortTermLufs": to_json_series(short_term, 1),
                "bandsDbfs": {key: to_json_series(band_series[:, i], 1) for i, (key, *_rest) in enumerate(TONAL_BANDS)},
                "centroidHz": to_json_series(centroid_series, 0),
                "harmonicity": to_json_series(harmonicity_series, 3),
                "flatnessDb": to_json_series(flatness_series, 1),
                "onsetStrength": to_json_series(onset_series, 3),
                "onsetDensity": to_json_series(density, 2),
                "localBpm": to_json_series(tempogram_series(rhythm.local_bpm), 1),
                "beatBpm": to_json_series(beat_tempo_series, 1),
                "pulseClarity": to_json_series(tempogram_series(rhythm.pulse_clarity), 3),
                "rhythmicNovelty": to_json_series(tempogram_series(rhythm.rhythmic_novelty), 3),
            },
        },
        "timbreTrajectory": {
            "hopS": timbre.window_s,
            "novelty": to_json_series(timbre.novelty, 3),
            "color": [[round(float(v), 3) for v in row] for row in timbre.color],
        },
        "waveform": waveform,
    }


def _essentia_version() -> str | None:
    try:
        import essentia  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        return None
    return getattr(essentia, "__version__", "unknown")
