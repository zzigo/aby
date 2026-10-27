"""ITU-R BS.1770-4 / EBU R128 loudness through ffmpeg's ebur128 filter.

ffmpeg reports integrated loudness (I), loudness range (LRA, EBU Tech 3342),
sample peak and true peak (4x oversampled), and logs momentary (400 ms) and
short-term (3 s) loudness every 100 ms. PLR is derived as true peak minus I.
"""

from __future__ import annotations

import math
import re
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO

_FRAME = re.compile(
    r"t:\s*(?P<t>[\d.]+)\s+TARGET:.*?M:\s*(?P<m>-?inf|-?[\d.]+)\s+S:\s*(?P<s>-?inf|-?[\d.]+)"
)
_SUMMARY = {
    "integrated": re.compile(r"Integrated loudness:\s*\n\s*I:\s*(-?inf|-?[\d.]+) LUFS"),
    "lra": re.compile(r"Loudness range:\s*\n\s*LRA:\s*(-?inf|-?[\d.]+) LU"),
    "lra_low": re.compile(r"LRA low:\s*(-?inf|-?[\d.]+) LUFS"),
    "lra_high": re.compile(r"LRA high:\s*(-?inf|-?[\d.]+) LUFS"),
    "sample_peak": re.compile(r"Sample peak:\s*\n\s*Peak:\s*(-?inf|-?[\d.]+) dBFS"),
    "true_peak": re.compile(r"True peak:\s*\n\s*Peak:\s*(-?inf|-?[\d.]+) dBFS"),
}


def _number(text: str | None) -> float | None:
    if text is None:
        return None
    value = float(text)
    return value if math.isfinite(value) else None


@dataclass
class LoudnessResult:
    integrated_lufs: float | None
    lra_lu: float | None
    lra_low_lufs: float | None
    lra_high_lufs: float | None
    sample_peak_dbfs: float | None
    true_peak_dbtp: float | None
    momentary: list[tuple[float, float | None]] = field(default_factory=list)
    short_term: list[tuple[float, float | None]] = field(default_factory=list)

    @property
    def plr_db(self) -> float | None:
        if self.true_peak_dbtp is None or self.integrated_lufs is None:
            return None
        return self.true_peak_dbtp - self.integrated_lufs


def _floor_silence(value: float | None) -> float | None:
    # ffmpeg reports -120.7 for an empty gating block; treat it as absent.
    return None if value is None or value <= -120 else value


def parse_ebur128_log(log: str) -> LoudnessResult:
    momentary: list[tuple[float, float | None]] = []
    short_term: list[tuple[float, float | None]] = []
    for match in _FRAME.finditer(log):
        t = float(match["t"])
        momentary.append((t, _floor_silence(_number(match["m"]))))
        short_term.append((t, _floor_silence(_number(match["s"]))))
    summary_start = log.rfind("Summary:")
    summary = log[summary_start:] if summary_start >= 0 else ""
    values = {key: _number(pattern.search(summary)[1]) if pattern.search(summary) else None
              for key, pattern in _SUMMARY.items()}
    integrated = values["integrated"]
    if integrated is not None and integrated <= -70:
        integrated = None
    return LoudnessResult(
        integrated_lufs=integrated,
        lra_lu=values["lra"],
        lra_low_lufs=values["lra_low"],
        lra_high_lufs=values["lra_high"],
        sample_peak_dbfs=values["sample_peak"],
        true_peak_dbtp=values["true_peak"],
        momentary=momentary,
        short_term=short_term,
    )


@dataclass
class LoudnessJob:
    process: subprocess.Popen[bytes]
    log: IO[str]


def start_loudness(path: Path, ffmpeg: str, max_duration_s: float) -> LoudnessJob:
    """Start the measurement in a child process so it overlaps feature extraction.

    The per-frame log goes to a temporary file: a pipe would fill and stall ffmpeg
    until the parent starts reading.
    """
    log = tempfile.TemporaryFile(mode="w+", encoding="utf-8")
    process = subprocess.Popen(
        [ffmpeg, "-hide_banner", "-nostdin", "-i", str(path), "-map", "0:a:0", "-vn",
         "-t", f"{max_duration_s:.3f}", "-af", "ebur128=peak=sample+true:framelog=info",
         "-f", "null", "-"],
        stdout=subprocess.DEVNULL, stderr=log,
    )
    return LoudnessJob(process, log)


def finish_loudness(job: LoudnessJob) -> LoudnessResult:
    job.process.wait()
    job.log.seek(0)
    text = job.log.read()
    job.log.close()
    if job.process.returncode != 0:
        raise RuntimeError(f"ffmpeg ebur128 failed: {text.strip()[-2000:]}")
    return parse_ebur128_log(text)
