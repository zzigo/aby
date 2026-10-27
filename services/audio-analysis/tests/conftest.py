from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from scipy.io import wavfile

SR = 44_100


def write(path: Path, signal: np.ndarray) -> Path:
    stereo = signal if signal.ndim == 2 else np.column_stack([signal, signal])
    wavfile.write(path, SR, stereo.astype(np.float32))
    return path


def sine(freq: float, seconds: float, peak_dbfs: float) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return (10 ** (peak_dbfs / 20) * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def harmonic_tone(f0: float, seconds: float, partials: int = 12) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    tone = sum(np.sin(2 * np.pi * f0 * k * t) / k for k in range(1, partials + 1))
    return (0.25 * tone / np.max(np.abs(tone))).astype(np.float32)


def noise(seconds: float, level: float = 0.2, seed: int = 0) -> np.ndarray:
    return (level * np.random.default_rng(seed).standard_normal(int(seconds * SR))).astype(np.float32)


def click_track(bpm: float, seconds: float) -> np.ndarray:
    out = np.zeros(int(seconds * SR), np.float32)
    burst = noise(0.02, 0.8, seed=1) * np.exp(-np.linspace(0, 8, int(0.02 * SR)))
    period = 60.0 / bpm
    for start in np.arange(0.5, seconds - 0.1, period):
        i = int(start * SR)
        out[i:i + len(burst)] += burst
    return out


@pytest.fixture
def tmp_audio(tmp_path: Path):
    def make(name: str, signal: np.ndarray) -> Path:
        return write(tmp_path / f"{name}.wav", signal)
    return make
