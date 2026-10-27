"""Command line entry point: aby-audio-analysis INPUT [--output FILE]."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from .analyze import analyze_file


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="aby-audio-analysis", description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--output", "-o", type=Path, help="write JSON here instead of stdout")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    parser.add_argument("--beats", choices=["auto", "beat-this", "essentia", "dp"], default="auto")
    parser.add_argument("--max-duration", type=float, default=3600.0, help="seconds analysed from the start")
    parser.add_argument("--pretty", action="store_true")
    parser.add_argument("--summary", action="store_true", help="print a human summary to stderr")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)

    if not args.input.is_file():
        print(f"input not found: {args.input}", file=sys.stderr)
        return 2
    try:
        document = analyze_file(args.input, ffmpeg=args.ffmpeg, ffprobe=args.ffprobe, beats=args.beats,
                                max_duration_s=args.max_duration)
    except Exception as error:  # noqa: BLE001 - report any failure as a single line for the caller
        print(f"analysis failed: {error}", file=sys.stderr)
        return 1

    text = json.dumps(document, indent=2 if args.pretty else None, separators=None if args.pretty else (",", ":"), allow_nan=False)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        tmp = args.output.with_suffix(args.output.suffix + ".partial")
        tmp.write_text(text)
        tmp.replace(args.output)
    else:
        sys.stdout.write(text)
    if args.summary:
        print(format_summary(document), file=sys.stderr)
    return 0


def format_summary(document: dict) -> str:
    s = document["summary"]
    loud, rhythm = s["loudness"], s["rhythm"]
    lines = [
        f"duration      {document['source']['durationS']:.1f} s",
        f"loudness      I {loud['integratedLufs']} LUFS · TP {loud['truePeakDbtp']} dBTP · PLR {loud['plrDb']} dB · LRA {loud['lraLu']} LU",
        f"centroid      {s['centroidHz']['mean']} Hz (median {s['centroidHz']['median']})",
        f"harmonicity   {s['harmonicity']['mean']}",
        f"tempo         {rhythm['bpm']} BPM ({document['analyzer']['beatBackend']}) · onsets {rhythm['onsetRate']}/s · rhythmic change {rhythm['rhythmicChange']}",
        f"timbre        {s['timbre']['zoneCount']} zones / {s['timbre']['segmentCount']} segments: "
        + " ".join(f"{z['label']}[{z['start']:.0f}-{z['end']:.0f}]" for z in document["zones"]),
        "tonal balance " + " · ".join(f"{b['label']} {b['relativeDb']}" for b in s["tonalBalance"]["bands"]),
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())
