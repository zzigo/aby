"""Timbral trajectory, novelty-based boundaries and clustered timbral zones.

Features: MFCC 1-20 (DCT-II of the 96-band log-mel spectrum, c0 dropped so the
description is level-independent), log2 centroid and spectral flatness, pooled
into 0.5 s windows and z-scored. Boundaries are multiscale Foote novelty peaks;
zones are the boundary segments grouped by agglomerative (Ward) clustering with
k chosen by silhouette, so recurring timbres share a label.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.fft import dct

from .novelty import foote_novelty, normalize, pick_peaks

WINDOW_S = 0.5
N_MFCC = 20
MIN_ZONE_S = 6.0
MAX_ZONES = 8


@dataclass
class TimbreResult:
    window_s: float
    novelty: np.ndarray      # per window, 0..1
    color: np.ndarray        # (W, 3) first three principal components mapped to 0..1
    boundaries_s: np.ndarray
    segments: list[tuple[float, float, str]]
    silhouette: float | None


def mfcc_from_log_mel(log_mel_db: np.ndarray) -> np.ndarray:
    return dct(log_mel_db, type=2, axis=1, norm="ortho")[:, 1:N_MFCC + 1]


def pool(values: np.ndarray, frame_times: np.ndarray, active: np.ndarray, window_s: float, length: int) -> tuple[np.ndarray, np.ndarray]:
    index = np.clip((frame_times / window_s).astype(int), 0, length - 1)
    weights = active.astype(float)
    totals = np.bincount(index, weights=weights, minlength=length)
    pooled = np.stack([np.bincount(index, weights=values[:, d] * weights, minlength=length) for d in range(values.shape[1])], axis=1)
    valid = totals > 0
    pooled[valid] /= totals[valid, None]
    return pooled, valid


def silhouette(features: np.ndarray, labels: np.ndarray) -> float:
    unique = np.unique(labels)
    if len(unique) < 2 or len(unique) >= len(features):
        return -1.0
    distances = np.linalg.norm(features[:, None, :] - features[None, :, :], axis=2)
    scores = []
    for i, label in enumerate(labels):
        same = labels == label
        same[i] = False
        if not same.any():
            scores.append(0.0)
            continue
        a = distances[i, same].mean()
        b = min(distances[i, labels == other].mean() for other in unique if other != label)
        scores.append((b - a) / max(a, b, 1e-12))
    return float(np.mean(scores))


def letters(labels: np.ndarray) -> list[str]:
    mapping: dict[int, str] = {}
    out = []
    for label in labels:
        if label not in mapping:
            mapping[label] = chr(ord("A") + len(mapping))
        out.append(mapping[label])
    return out


def analyze_timbre(log_mel_db: np.ndarray, centroid_hz: np.ndarray, flatness_db: np.ndarray,
                   frame_times: np.ndarray, active: np.ndarray, duration_s: float) -> TimbreResult:
    length = max(1, int(np.ceil(duration_s / WINDOW_S)))
    descriptors = np.column_stack([
        mfcc_from_log_mel(log_mel_db),
        np.log2(np.nan_to_num(centroid_hz, nan=1000.0).clip(20.0)),
        np.nan_to_num(flatness_db, nan=-30.0),
    ])
    pooled, valid = pool(descriptors, frame_times, active, WINDOW_S, length)
    if valid.sum() < 4:
        return TimbreResult(WINDOW_S, np.zeros(length), np.full((length, 3), 0.5), np.empty(0), [(0.0, duration_s, "A")], None)

    # Silent windows inherit the nearest valid description so they do not create spurious edges.
    valid_index = np.flatnonzero(valid)
    nearest = valid_index[np.clip(np.searchsorted(valid_index, np.arange(length)), 0, len(valid_index) - 1)]
    pooled = pooled[nearest]
    mean, std = pooled[valid].mean(axis=0), pooled[valid].std(axis=0) + 1e-6
    z = (pooled - mean) / std

    novelty = normalize(0.5 * normalize(foote_novelty(z, half_width=8)) + 0.5 * normalize(foote_novelty(z, half_width=16)))
    min_distance = int(MIN_ZONE_S / WINDOW_S)
    peaks = pick_peaks(novelty, min_distance=min_distance, threshold=0.08, median_window=int(30 / WINDOW_S))
    peaks = peaks[(peaks >= min_distance // 2) & (peaks <= length - min_distance // 2)]
    max_boundaries = max(0, int(duration_s // 10.0))
    if len(peaks) > max_boundaries:
        peaks = np.sort(peaks[np.argsort(-novelty[peaks])[:max_boundaries]])

    edges = np.concatenate([[0], peaks, [length]])
    segment_features = np.array([z[a:b].mean(axis=0) for a, b in zip(edges[:-1], edges[1:], strict=True)])
    best_labels, best_score = np.arange(len(segment_features)), None
    if len(segment_features) >= 3:
        tree = linkage(segment_features, method="ward")
        scored = []
        for k in range(2, min(MAX_ZONES, len(segment_features) - 1) + 1):
            labels = fcluster(tree, k, criterion="maxclust")
            scored.append((k, silhouette(segment_features, labels), labels))
        top = max(score for _, score, _ in scored)
        # Parsimony: the smallest k within 90 % of the best silhouette names fewer, more legible zones.
        _, best_score, best_labels = next(item for item in scored if item[1] >= 0.9 * top)
    names = letters(np.asarray(best_labels))
    segments = [(round(a * WINDOW_S, 2), round(min(b * WINDOW_S, duration_s), 2), name)
                for a, b, name in zip(edges[:-1], edges[1:], names, strict=True)]

    centred = z - z.mean(axis=0)
    _, _, vt = np.linalg.svd(centred[valid], full_matrices=False)
    projected = centred @ vt[:3].T
    lo, hi = np.percentile(projected, 2, axis=0), np.percentile(projected, 98, axis=0)
    color = np.clip((projected - lo) / np.maximum(hi - lo, 1e-9), 0.0, 1.0)
    if color.shape[1] < 3:
        color = np.pad(color, ((0, 0), (0, 3 - color.shape[1])), constant_values=0.5)

    return TimbreResult(WINDOW_S, novelty, color, edges[1:-1] * WINDOW_S, segments, best_score)
