"""Block-wise STFT features: tonal balance, centroid, flatness, harmonicity, log-mel.

All per-frame quantities are computed from one Hann-windowed STFT
(n_fft = 2048, hop = 512 at 44.1 kHz, i.e. 46 ms windows every 11.6 ms).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from scipy.ndimage import median_filter

N_FFT = 2048
HOP = 512
N_MELS = 96
HPSS_KERNEL = 17          # bins (~370 Hz) for the percussive (vertical) median
HPSS_TIME_KERNEL = 9      # decimated frames (~210 ms) for the harmonic (horizontal) median
HPSS_DECIMATION = 2
HARMONICITY_RANGE_HZ = (50.0, 10_000.0)
FLATNESS_RANGE_HZ = (60.0, 10_000.0)

# Contiguous partition of the audible band. The first five follow the requested
# low/mid split; presence and air close the partition so relative levels sum to 0 dB.
TONAL_BANDS: tuple[tuple[str, str, float, float], ...] = (
    ("sub", "Sub", 20.0, 60.0),
    ("bass", "Bass", 60.0, 120.0),
    ("lowMid", "Low-mid", 120.0, 250.0),
    ("mid", "Mid", 250.0, 500.0),
    ("upperMid", "Upper-mid", 500.0, 2_000.0),
    ("presence", "Presence", 2_000.0, 6_000.0),
    ("air", "Air", 6_000.0, 20_000.0),
)


def third_octave_centers() -> np.ndarray:
    # IEC 61260 base-10 centres from 25 Hz to 16 kHz.
    return 1000.0 * 10 ** (np.arange(-16, 13) / 10)


def hz_to_mel(hz: np.ndarray | float) -> np.ndarray:
    return 2595.0 * np.log10(1.0 + np.asarray(hz) / 700.0)


def mel_to_hz(mel: np.ndarray) -> np.ndarray:
    return 700.0 * (10 ** (mel / 2595.0) - 1.0)


def mel_filterbank(sample_rate: int, n_fft: int, n_mels: int, f_min: float = 30.0, f_max: float = 16_000.0) -> np.ndarray:
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sample_rate)
    f_max = min(f_max, sample_rate / 2)
    edges = mel_to_hz(np.linspace(hz_to_mel(f_min), hz_to_mel(f_max), n_mels + 2))
    bank = np.zeros((len(freqs), n_mels), dtype=np.float32)
    for m in range(n_mels):
        lo, centre, hi = edges[m], edges[m + 1], edges[m + 2]
        rising = (freqs - lo) / max(centre - lo, 1e-9)
        falling = (hi - freqs) / max(hi - centre, 1e-9)
        bank[:, m] = np.maximum(0.0, np.minimum(rising, falling)) * (2.0 / (hi - lo))
    return bank


def band_matrix(freqs: np.ndarray, bands: list[tuple[float, float]]) -> np.ndarray:
    matrix = np.zeros((len(freqs), len(bands)), dtype=np.float32)
    for index, (lo, hi) in enumerate(bands):
        matrix[(freqs >= lo) & (freqs < hi), index] = 1.0
    return matrix


@dataclass
class FrameFeatures:
    sample_rate: int
    hop: int
    n_fft: int
    rms: np.ndarray            # (F,) linear RMS of the unwindowed frame
    band_ms: np.ndarray        # (F, 7) band mean-square, sine-referenced (0 dB = full-scale sine)
    third_octave_ms: np.ndarray  # (F, 29)
    centroid_hz: np.ndarray    # (F,)
    flatness_db: np.ndarray    # (F,) Wiener entropy in dB, 0 = white noise
    harmonicity: np.ndarray    # (F,) harmonic share of energy after HPSS, 0..1
    log_mel: np.ndarray        # (F, N_MELS) dB

    @property
    def frame_rate(self) -> float:
        return self.sample_rate / self.hop

    @property
    def frame_times(self) -> np.ndarray:
        return (np.arange(len(self.rms)) * self.hop + self.n_fft / 2) / self.sample_rate


def _frames(signal: np.ndarray, start_frame: int, end_frame: int) -> np.ndarray:
    first = start_frame * HOP
    last = (end_frame - 1) * HOP + N_FFT
    chunk = np.asarray(signal[first:min(last, len(signal))], dtype=np.float32)
    if len(chunk) < last - first:
        chunk = np.pad(chunk, (0, last - first - len(chunk)))
    return sliding_window_view(chunk, N_FFT)[::HOP]


def extract_frame_features(signal: np.ndarray, sample_rate: int, block_frames: int = 4096) -> FrameFeatures:
    total_frames = 1 + max(0, (len(signal) - N_FFT)) // HOP
    window = np.hanning(N_FFT).astype(np.float32)
    # One-sided power to signal mean-square (Parseval), then x2 so a full-scale sine reads 0 dB.
    power_scale = 2.0 * 2.0 / (N_FFT * float(np.sum(window ** 2)))
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / sample_rate).astype(np.float32)
    bands = band_matrix(freqs, [(lo, min(hi, sample_rate / 2)) for _, _, lo, hi in TONAL_BANDS])
    centres = third_octave_centers()
    thirds = band_matrix(freqs, [(c / 2 ** (1 / 6), c * 2 ** (1 / 6)) for c in centres])
    mel = mel_filterbank(sample_rate, N_FFT, N_MELS)
    centroid_mask = freqs >= 20.0
    flat_mask = (freqs >= FLATNESS_RANGE_HZ[0]) & (freqs < FLATNESS_RANGE_HZ[1])
    hpss_bins = int(np.searchsorted(freqs, HARMONICITY_RANGE_HZ[1]))
    hpss_low = int(np.searchsorted(freqs, HARMONICITY_RANGE_HZ[0]))
    margin = (HPSS_TIME_KERNEL // 2 + 1) * HPSS_DECIMATION

    rms = np.zeros(total_frames, np.float32)
    band_ms = np.zeros((total_frames, bands.shape[1]), np.float32)
    third_ms = np.zeros((total_frames, thirds.shape[1]), np.float32)
    centroid = np.full(total_frames, np.nan, np.float32)
    flatness = np.full(total_frames, np.nan, np.float32)
    harmonicity = np.full(total_frames, np.nan, np.float32)
    log_mel = np.zeros((total_frames, N_MELS), np.float32)

    for start in range(0, total_frames, block_frames):
        end = min(total_frames, start + block_frames)
        ctx_start, ctx_end = max(0, start - margin), min(total_frames, end + margin)
        frames = _frames(signal, ctx_start, ctx_end)
        magnitude = np.abs(np.fft.rfft(frames * window, axis=1)).astype(np.float32)
        power = magnitude ** 2
        core = slice(start - ctx_start, start - ctx_start + (end - start))
        p_core, m_core = power[core], magnitude[core]

        rms[start:end] = np.sqrt(np.mean(frames[core] ** 2, axis=1))
        band_ms[start:end] = (p_core @ bands) * power_scale
        third_ms[start:end] = (p_core @ thirds) * power_scale
        log_mel[start:end] = 10.0 * np.log10(p_core @ mel * power_scale + 1e-12)

        weights = m_core[:, centroid_mask]
        weight_sum = weights.sum(axis=1)
        valid = weight_sum > 1e-6
        centroid[start:end][valid] = (weights[valid] @ freqs[centroid_mask]) / weight_sum[valid]

        band_power = p_core[:, flat_mask] + 1e-12
        flat = np.exp(np.mean(np.log(band_power), axis=1)) / np.mean(band_power, axis=1)
        flat_valid = np.mean(band_power, axis=1) > 1e-9
        flatness[start:end][flat_valid] = 10.0 * np.log10(flat[flat_valid])

        # Median-filtering HPSS (Fitzgerald 2010) with Wiener-style soft masks, computed on
        # every second frame (the masks vary slowly) and held for the skipped frame.
        limited = magnitude[::HPSS_DECIMATION, hpss_low:hpss_bins]
        harmonic = median_filter(limited, size=(HPSS_TIME_KERNEL, 1), mode="nearest")
        percussive = median_filter(limited, size=(1, HPSS_KERNEL), mode="nearest")
        mask = harmonic ** 2 / (harmonic ** 2 + percussive ** 2 + 1e-12)
        mask = np.repeat(mask, HPSS_DECIMATION, axis=0)[:len(magnitude)]
        limited_power = magnitude[core, hpss_low:hpss_bins] ** 2
        energy = limited_power.sum(axis=1)
        h_valid = energy > 1e-6
        harmonicity[start:end][h_valid] = (mask[core] * limited_power).sum(axis=1)[h_valid] / energy[h_valid]

    return FrameFeatures(
        sample_rate=sample_rate, hop=HOP, n_fft=N_FFT, rms=rms, band_ms=band_ms,
        third_octave_ms=third_ms, centroid_hz=centroid, flatness_db=flatness,
        harmonicity=harmonicity, log_mel=log_mel,
    )


def active_frame_mask(rms: np.ndarray, floor_dbfs: float = -60.0, relative_db: float = 35.0) -> np.ndarray:
    """Frames that carry signal: above an absolute floor and within relative_db of the loud end."""
    level = 20.0 * np.log10(rms + 1e-12) + 3.0103
    if not np.any(level > floor_dbfs):
        return np.zeros_like(rms, dtype=bool)
    loud = np.percentile(level[level > floor_dbfs], 95)
    return (level > floor_dbfs) & (level > loud - relative_db)
