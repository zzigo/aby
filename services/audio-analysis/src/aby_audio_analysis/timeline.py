"""Resampling of frame-level features onto the fixed 10 Hz analysis timeline."""

from __future__ import annotations

import numpy as np


def bin_indices(times: np.ndarray, hop_s: float, length: int) -> np.ndarray:
    return np.clip((np.asarray(times) / hop_s).astype(np.int64), 0, length - 1)


def mean_power_db(power: np.ndarray, indices: np.ndarray, length: int, floor_db: float = -120.0) -> np.ndarray:
    """Average power-like values per bin and convert to dB; supports (F,) or (F, B)."""
    power = np.asarray(power, dtype=np.float64)
    counts = np.bincount(indices, minlength=length).astype(np.float64)
    if power.ndim == 1:
        sums = np.bincount(indices, weights=power, minlength=length)
    else:
        sums = np.stack([np.bincount(indices, weights=power[:, b], minlength=length) for b in range(power.shape[1])], axis=1)
        counts = counts[:, None]
    with np.errstate(divide="ignore", invalid="ignore"):
        mean = np.where(counts > 0, sums / np.maximum(counts, 1), np.nan)
        db = 10.0 * np.log10(mean)
    return np.where(np.isfinite(db), np.maximum(db, floor_db), np.nan)


def weighted_mean(values: np.ndarray, weights: np.ndarray, indices: np.ndarray, length: int) -> np.ndarray:
    values = np.asarray(values, dtype=np.float64)
    weights = np.where(np.isfinite(values), np.asarray(weights, dtype=np.float64), 0.0)
    filled = np.where(np.isfinite(values), values, 0.0)
    totals = np.bincount(indices, weights=weights, minlength=length)
    sums = np.bincount(indices, weights=filled * weights, minlength=length)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(totals > 1e-12, sums / totals, np.nan)


def interpolate(source_times: np.ndarray, source_values: np.ndarray, length: int, hop_s: float) -> np.ndarray:
    if len(source_times) == 0:
        return np.full(length, np.nan)
    target = (np.arange(length) + 0.5) * hop_s
    return np.interp(target, source_times, source_values, left=source_values[0], right=source_values[-1])


def to_json_series(values: np.ndarray, digits: int = 3) -> list[float | None]:
    return [None if not np.isfinite(v) else round(float(v), digits) for v in np.asarray(values, dtype=np.float64)]
