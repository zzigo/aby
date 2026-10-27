"""Decoding through ffmpeg into a memory-mapped mono float32 signal."""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np


@dataclass(frozen=True)
class SourceInfo:
    duration_s: float | None
    sample_rate: int | None
    channels: int | None
    codec: str | None


@dataclass(frozen=True)
class DecodedSignal:
    samples: np.ndarray
    sample_rate: int

    @property
    def duration_s(self) -> float:
        return len(self.samples) / self.sample_rate


class DecodeError(RuntimeError):
    pass


def probe(path: Path, ffprobe: str) -> SourceInfo:
    try:
        completed = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
             "stream=sample_rate,channels,codec_name:format=duration", "-of", "json", str(path)],
            capture_output=True, text=True, timeout=60, check=True,
        )
        payload = json.loads(completed.stdout or "{}")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return SourceInfo(None, None, None, None)
    stream = (payload.get("streams") or [{}])[0]
    duration = payload.get("format", {}).get("duration")
    return SourceInfo(
        duration_s=float(duration) if duration not in (None, "N/A") else None,
        sample_rate=int(stream["sample_rate"]) if stream.get("sample_rate") else None,
        channels=int(stream["channels"]) if stream.get("channels") else None,
        codec=stream.get("codec_name"),
    )


def decode_mono(path: Path, ffmpeg: str, sample_rate: int, workdir: Path, max_duration_s: float,
                channels: int | None = None) -> DecodedSignal:
    """Decode the first audio stream to mono float32 on disk and memory-map it.

    A memory map keeps long recordings out of resident memory; block-wise feature
    extraction reads only the slices it needs.
    """
    raw = workdir / "signal.f32"
    # ffmpeg's -ac 1 sums stereo at -3 dB per channel; an explicit mean keeps the mid
    # signal calibrated so a full-scale sine on both channels still reads 0 dBFS.
    downmix = ["-af", "pan=mono|c0=0.5*c0+0.5*c1"] if channels == 2 else ["-ac", "1"]
    command = [
        ffmpeg, "-v", "error", "-nostdin", "-y", "-i", str(path), "-map", "0:a:0", "-vn",
        "-t", f"{max_duration_s:.3f}", *downmix, "-ar", str(sample_rate), "-f", "f32le", str(raw),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0:
        raise DecodeError(f"ffmpeg decode failed: {completed.stderr.strip()[-2000:]}")
    size = raw.stat().st_size if raw.exists() else 0
    if size < 4 * 2048:
        raise DecodeError("decoded audio is empty or shorter than one analysis frame")
    samples = np.memmap(raw, dtype="<f4", mode="r")
    return DecodedSignal(samples=samples, sample_rate=sample_rate)
