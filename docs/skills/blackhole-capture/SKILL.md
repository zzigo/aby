---
name: blackhole-capture
description: Record a track playing in Spotify, YouTube or any macOS app through BlackHole 16ch and analyse it with Aby (LUFS, true peak, PLR, LRA, tonal balance, centroid, harmonicity, rhythmic and timbral change). Use when the user asks to capture, record or analyse streamed audio in aby.
---

# BlackHole 16ch capture for Aby

Records system audio routed through BlackHole 16ch into a temporary 32-bit float WAV,
trims leading/trailing silence, and analyses it with `services/audio-analysis`
(Essentia + ffmpeg EBU R128). Results land in Aby's ephemeral captures (`/analysis`,
TTL 24 h) or, with `--local`, in a JSON file next to the recording.

## 1. Check the setup (once per machine)

Run from the aby repo root on the Mac:

```bash
bun run capture -- --list            # must list "BlackHole 16ch"
ffmpeg -version | head -1            # brew install ffmpeg
uv --version                         # needed for --local and for the server analyzer
```

Routing: in Audio MIDI Setup create a Multi-Output Device (e.g. "Aby Capture") with
the speakers/headphones as clock source plus BlackHole 16ch, drift correction on for
BlackHole. Stereo playback reaches BlackHole channels 1–2. Optional automation:
`brew install switchaudio-osx` and pass `--switch-output "Aby Capture"`; the previous
output is restored afterwards.

If BlackHole is missing, say so and stop (`brew install blackhole-16ch`, then reboot
or restart coreaudiod). Do not install system extensions on the user's behalf.

## 2. Measurement hygiene (tell the user before recording)

- Set the player's own volume to 100 %. App volume scales the signal before BlackHole
  and shifts every LUFS / dBTP reading.
- Spotify: turn off Settings → Playback → "Enable audio normalization", or the
  capture measures Spotify's -14 LUFS (or -11/-19) target instead of the master.
  YouTube applies a turn-down only (content above about -14 LUFS); "Stats for nerds"
  shows "content loudness".
- Streams are lossy (Ogg Vorbis/AAC/Opus). True peak and air-band levels describe the
  decoded stream, not the original master; overs above 0 dBTP are common and real.
- Keep other sounds (notifications, other tabs) off the Multi-Output device.

## 3. Record and analyse

Ask for a label (artist – title) if the user did not give one. Then, typical forms:

```bash
# Start playback first or right after; stops on 4 s of silence after the track
bun run capture -- --label "Artist – Title" --until-silence 4

# Fixed length, local analysis only (no server), keep the WAV
bun run capture -- --label "Artist – Title" --duration 240 --local --keep

# Against the production instance through the tunnel (needs a capture token)
ABY_URL=http://localhost:4332 ABY_CAPTURE_TOKEN=… bun run capture -- --label "…"
```

The command blocks while recording; Ctrl-C ends the take cleanly (ffmpeg receives `q`).
For a server upload it polls until the analysis finishes and prints the summary plus an
`/analysis?capture=<id>` link. With `--local` it prints the JSON path; summarise it from
the file (`summary.loudness`, `summary.tonalBalance.bands`, `summary.rhythm`, `zones`).

## 4. Report back

Give the user, in this order: integrated LUFS, true peak dBTP, PLR, LRA; the seven band
levels relative to the total (sub 20–60, bass 60–120, low-mid 120–250, mid 250–500,
upper-mid 500–2k, presence 2–6k, air 6–20k); centroid; harmonicity; tempo with the beat
backend used; rhythmic change; the timbral zone sequence (e.g. A B A C). Mention the
caveats from step 2 that apply. Point to the `/analysis` page for the layered view
(keys 1–8 toggle layers, 0 all).

## Troubleshooting

- "nothing was recorded": the app is not playing to the Multi-Output device, or the
  channels differ (`--channels 3,4` if the app outputs there).
- Server unreachable: run `bun run dev` or use `--local`.
- 401 from production: set `ABY_CAPTURE_TOKEN` and `ABY_CAPTURE_OWNER_ID` on the server
  (`.env`) and the same token locally.
- 413: raise `ABY_ANALYSIS_CAPTURE_MAX_BYTES` and adapter-node's `BODY_SIZE_LIMIT`.
