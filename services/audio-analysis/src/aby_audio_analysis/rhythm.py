"""Onset strength, tempogram, rhythmic novelty and beat tracking.

Backends for beats, in order of preference when `auto`:
  beat-this  neural beat/downbeat tracker (Foscarin et al., ISMIR 2024), optional extra
  essentia   RhythmExtractor2013, multifeature method (Zapata et al. 2014)
  dp         dynamic-programming tracker on the onset envelope (Ellis 2007)
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

import numpy as np
from scipy.ndimage import maximum_filter1d, uniform_filter1d

from .novelty import foote_novelty, normalize

log = logging.getLogger(__name__)

TEMPOGRAM_WINDOW_S = 8.0
TEMPOGRAM_HOP_S = 0.5
MIN_BPM, MAX_BPM = 30.0, 300.0


@dataclass
class RhythmResult:
    backend: str
    bpm: float | None
    bpm_confidence: float | None
    beats: np.ndarray
    downbeats: np.ndarray
    onset_times: np.ndarray
    onset_envelope: np.ndarray
    onset_rate: float
    tempogram_times: np.ndarray
    local_bpm: np.ndarray
    pulse_clarity: np.ndarray
    rhythmic_novelty: np.ndarray
    notes: list[str] = field(default_factory=list)


def onset_envelope(log_mel: np.ndarray) -> np.ndarray:
    """SuperFlux-style positive flux: frame minus max-filtered previous frame (Böck & Widmer 2013)."""
    if len(log_mel) < 2:
        return np.zeros(len(log_mel))
    compressed = np.log1p(np.power(10.0, (log_mel - log_mel.max()) / 10.0) * 1e4)
    reference = maximum_filter1d(compressed[:-1], size=3, axis=1)
    flux = np.maximum(compressed[1:] - reference, 0.0).sum(axis=1)
    return np.concatenate([[0.0], flux])


def pick_onsets(envelope: np.ndarray, frame_rate: float) -> np.ndarray:
    if envelope.size == 0 or envelope.max() <= 0:
        return np.array([], dtype=int)
    scale = np.percentile(envelope, 99) or envelope.max()
    norm = envelope / scale
    peak = norm == maximum_filter1d(norm, size=max(3, int(0.06 * frame_rate)), mode="nearest")
    average = uniform_filter1d(norm, size=max(3, int(0.2 * frame_rate)), mode="nearest")
    candidates = np.flatnonzero(peak & (norm > average + 0.08) & (norm > 0.05))
    if candidates.size == 0:
        return candidates
    min_gap = max(1, int(0.03 * frame_rate))
    kept = [candidates[0]]
    for index in candidates[1:]:
        if index - kept[-1] >= min_gap:
            kept.append(index)
    return np.asarray(kept, dtype=int)


def _tempo_prior(lags_s: np.ndarray) -> np.ndarray:
    bpm = 60.0 / lags_s
    return np.exp(-0.5 * (np.log2(bpm / 120.0) / 1.0) ** 2)


def tempogram(envelope: np.ndarray, frame_rate: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Windowed, normalised autocorrelation of the onset envelope (Grosche & Müller 2011)."""
    window = int(TEMPOGRAM_WINDOW_S * frame_rate)
    hop = max(1, int(TEMPOGRAM_HOP_S * frame_rate))
    min_lag = max(1, int(frame_rate * 60.0 / MAX_BPM))
    max_lag = min(window - 1, int(frame_rate * 60.0 / MIN_BPM))
    if len(envelope) < window or max_lag <= min_lag:
        return np.empty((0, 0)), np.empty(0), np.empty(0)
    taper = np.hanning(window)
    starts = np.arange(0, len(envelope) - window + 1, hop)
    columns = []
    for start in starts:
        segment = envelope[start:start + window]
        segment = (segment - segment.mean()) * taper
        spectrum = np.fft.rfft(segment, n=2 * window)
        acf = np.fft.irfft(np.abs(spectrum) ** 2)[:max_lag + 1]
        columns.append(acf[min_lag:] / acf[0] if acf[0] > 1e-12 else np.zeros(max_lag + 1 - min_lag))
    lags_s = np.arange(min_lag, max_lag + 1) / frame_rate
    times = (starts + window / 2) / frame_rate
    return np.asarray(columns), lags_s, times


def _dp_beats(envelope: np.ndarray, frame_rate: float, bpm: float, tightness: float = 100.0) -> np.ndarray:
    period = frame_rate * 60.0 / bpm
    local = envelope / (envelope.std() + 1e-9)
    score = local.copy()
    backlink = np.full(len(local), -1)
    lo, hi = int(round(-2 * period)), int(round(-period / 2))
    offsets = np.arange(lo, hi + 1)
    penalty = -tightness * np.log(-offsets / period) ** 2
    for t in range(-lo, len(local)):
        candidates = score[t + offsets] + penalty
        best = int(np.argmax(candidates))
        score[t] = local[t] + candidates[best]
        backlink[t] = t + offsets[best]
    tail = max(1, int(period))
    t = len(score) - tail + int(np.argmax(score[-tail:]))
    beats = []
    while t >= 0:
        beats.append(t)
        t = backlink[t]
    return np.asarray(beats[::-1], dtype=float) / frame_rate


def _essentia_beats(signal: np.ndarray) -> tuple[float, float, np.ndarray]:
    import essentia.standard as es  # noqa: PLC0415

    extractor = es.RhythmExtractor2013(method="multifeature")
    bpm, ticks, confidence, _, _ = extractor(np.ascontiguousarray(signal, dtype=np.float32))
    # The multifeature confidence ranges 0..5.32; >3.5 is regarded as reliable.
    return float(bpm), float(min(1.0, confidence / 5.32)), np.asarray(ticks, dtype=float)


def _beat_this(signal: np.ndarray, sample_rate: int) -> tuple[np.ndarray, np.ndarray]:
    import torch  # noqa: PLC0415
    from beat_this.inference import Audio2Beats  # noqa: PLC0415

    device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    # The checkpoint is fetched once from the authors' release and cached by torch.hub.
    tracker = Audio2Beats(checkpoint_path="final0", device=device, dbn=False)
    beats, downbeats = tracker(np.asarray(signal, dtype=np.float64), sample_rate)
    return np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)


def essentia_available() -> bool:
    try:
        import essentia.standard  # noqa: F401, PLC0415
    except Exception:  # noqa: BLE001 - any import failure means the backend is unavailable
        return False
    return True


def analyze_rhythm(
    log_mel: np.ndarray,
    frame_rate: float,
    signal: np.ndarray,
    sample_rate: int,
    backend: str = "auto",
    essentia_max_s: float = 1800.0,
) -> RhythmResult:
    notes: list[str] = []
    envelope = onset_envelope(log_mel)
    onsets = pick_onsets(envelope, frame_rate)
    duration = len(envelope) / frame_rate
    onset_times = onsets / frame_rate

    gram, lags_s, gram_times = tempogram(envelope, frame_rate)
    if gram.size:
        weighted = np.clip(gram, 0, None) * _tempo_prior(lags_s)[None, :]
        local_bpm = 60.0 / lags_s[np.argmax(weighted, axis=1)]
        pulse_clarity = np.clip(gram.max(axis=1), 0.0, 1.0)
        rhythm_novelty = normalize(foote_novelty(np.clip(gram, 0, None), half_width=8))
        global_acf = np.clip(gram, 0, None).mean(axis=0) * _tempo_prior(lags_s)
        global_bpm = float(60.0 / lags_s[int(np.argmax(global_acf))])
    else:
        local_bpm = pulse_clarity = rhythm_novelty = np.empty(0)
        global_bpm = None
        notes.append("signal shorter than one tempogram window; tempo not estimated")

    beats = downbeats = np.empty(0)
    bpm, confidence, used = global_bpm, None, "none"
    order = [backend] if backend != "auto" else ["beat-this", "essentia", "dp"]
    for candidate in order:
        try:
            if candidate == "beat-this":
                beats, downbeats = _beat_this(signal, sample_rate)
                used = "beat-this"
            elif candidate == "essentia":
                if not essentia_available():
                    raise ImportError("essentia is not installed")
                if duration > essentia_max_s:
                    raise ValueError(f"recording longer than {essentia_max_s:.0f} s")
                bpm_e, confidence, beats = _essentia_beats(np.asarray(signal) if sample_rate == 44_100 else signal)
                bpm, used = bpm_e, "essentia-rhythmextractor2013"
            elif candidate == "dp":
                if global_bpm is None:
                    raise ValueError("no tempo estimate")
                beats, used = _dp_beats(envelope, frame_rate, global_bpm), "dp-ellis2007"
            break
        except Exception as error:  # noqa: BLE001 - fall through; beats are optional, the rest still stands
            if backend != "auto" or candidate != "beat-this":
                notes.append(f"{candidate} beat tracking unavailable: {error}")
            log.debug("beat backend %s failed: %s", candidate, error)

    if used == "beat-this" and len(beats) > 2:
        bpm = float(60.0 / np.median(np.diff(beats)))
        confidence = None

    return RhythmResult(
        backend=used, bpm=bpm, bpm_confidence=confidence, beats=beats, downbeats=downbeats,
        onset_times=onset_times, onset_envelope=envelope,
        onset_rate=float(len(onsets) / duration) if duration > 0 else 0.0,
        tempogram_times=gram_times, local_bpm=local_bpm, pulse_clarity=pulse_clarity,
        rhythmic_novelty=rhythm_novelty, notes=notes,
    )
