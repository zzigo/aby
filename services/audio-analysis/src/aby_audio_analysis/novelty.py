"""Foote checkerboard novelty over a self-similarity matrix, computed along the diagonal only."""

from __future__ import annotations

import numpy as np
from scipy.ndimage import maximum_filter1d, median_filter, uniform_filter1d


def checkerboard_kernel(half_width: int) -> np.ndarray:
    span = np.arange(-half_width, half_width) + 0.5
    gauss = np.exp(-0.5 * (span / (0.5 * half_width)) ** 2)
    sign = np.sign(span)
    return np.outer(sign, sign) * np.outer(gauss, gauss)


def foote_novelty(features: np.ndarray, half_width: int) -> np.ndarray:
    """Novelty N(i) = sum K(a,b) S(i+a, i+b) with cosine similarity S (Foote 2000).

    Only the 2L x 2L block around each diagonal point is formed, so memory stays
    O(n * L) instead of O(n^2) for long recordings.
    """
    n = len(features)
    if n < 4:
        return np.zeros(n)
    half_width = max(2, min(half_width, n // 2))
    norms = np.linalg.norm(features, axis=1, keepdims=True)
    unit = features / np.maximum(norms, 1e-9)
    padded = np.pad(unit, ((half_width, half_width), (0, 0)), mode="edge")
    kernel = checkerboard_kernel(half_width)
    novelty = np.empty(n)
    for i in range(n):
        block = padded[i:i + 2 * half_width]
        novelty[i] = float(np.sum(kernel * (block @ block.T)))
    return np.maximum(novelty, 0.0)


def normalize(series: np.ndarray) -> np.ndarray:
    finite = series[np.isfinite(series)]
    if finite.size == 0:
        return np.zeros_like(series)
    top = np.percentile(finite, 99.5)
    return np.clip(series / top, 0.0, 1.0) if top > 1e-12 else np.zeros_like(series)


def pick_peaks(series: np.ndarray, min_distance: int, threshold: float, median_window: int) -> np.ndarray:
    """Local maxima above an adaptive (moving median + threshold) curve, at least min_distance apart."""
    if len(series) < 3:
        return np.array([], dtype=int)
    smooth = uniform_filter1d(series, size=3, mode="nearest")
    local_max = smooth == maximum_filter1d(smooth, size=2 * min_distance + 1, mode="nearest")
    adaptive = median_filter(smooth, size=max(3, median_window), mode="nearest") + threshold
    candidates = np.flatnonzero(local_max & (smooth > adaptive))
    chosen: list[int] = []
    for index in sorted(candidates, key=lambda i: -smooth[i]):
        if all(abs(index - other) >= min_distance for other in chosen):
            chosen.append(int(index))
    return np.array(sorted(chosen), dtype=int)
