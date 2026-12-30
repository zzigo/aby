# iOS Video Playback

## Rule

Never render a `<track>` child in a `<video>` before `loadedmetadata`. On recent iOS versions WebKit rejects the whole video when a sidecar subtitle track is present while the source loads.

## Symptom (30 December 2026)

- Films with subtitles did not start on iPhone: the player stayed at `00:00`, showed a crossed-out Play icon, or reported `MediaError` code 4 (`MEDIA_ERR_SRC_NOT_SUPPORTED`).
- Films without subtitles played on the same phone.
- Every film played on desktop.

## Cause

The cinema player rendered one `<track>` per WebVTT sidecar together with the video source. iOS WebKit passes those tracks to the system player along with the video, and the system player refuses the asset. The files, codecs and HTTP responses were valid.

The reverse proxy log shows the signature. A rejected film downloads its complete `moov` index, reads `bytes=0-1445` again and stops. A film that plays continues with ranges inside `mdat`.

## Fix

In `apps/web/src/routes/view/+page.svelte`:

1. `mountedTracksFor` holds the URL whose metadata has loaded. `<track>` elements render only when it equals the current `videoUrl`.
2. `handleLoadedMetadata()` mounts the tracks, waits for `tick()` and then applies the track modes.
3. `applyTrackModes()` matches sidecars by their `<track>` element, not by index in `textTracks`. An MP4 with embedded text tracks shifts those indices.
4. The source is set with `src` on `<video>`. Load failures of a child `<source>` do not reach the `onerror` handler of `<video>`, which hid the error code.

Verified on the affected iPhone: a title with subtitles that failed before the change played after it, and the log shows sustained reads inside `mdat`.

## Related changes

- `/api/av/movies/play` returns a signed same-origin `videoUrl` and a presigned `directUrl` that the player uses as fallback.
- `/api/av/movies/stream` returns the exact range requested and resumes at the last delivered byte when the upstream stalls (`resilient-range.ts`). An earlier version capped each response at 4 MiB; AVFoundation failed to start any file tested against that behaviour. Do not shorten range responses.

These changes improve delivery and diagnosis. They did not fix the iOS rejection.

## Discarded hypotheses

| Hypothesis | Evidence against it |
|---|---|
| CORS mode on `<video>` | Films still failed after `crossorigin` was removed |
| Embedded `mov_text` streams | Titles without them also failed |
| Codec, profile or level | Accepted and rejected files shared encoder, profile and level |
| Slow or stalled downloads | The phone received the complete index before rejecting the file |

The comment about `mov_text` in `scripts/ingest-aby-movies.py` records the second hypothesis. Keeping subtitles as sidecars remains valid, but existing files need no conversion for this reason.

## Debugging checklist

1. Read `videoEl.error.code` on the device.
2. Compare a title that plays with one that fails, including its subtitles and page markup, before inspecting codecs.
3. Read the range sequence in the proxy log for one playback attempt.
4. Test on a physical iPhone. Desktop Safari and AVFoundation on macOS do not reproduce this failure.

## References

- https://github.com/videojs/video.js/issues/9648
- https://github.com/macasasa/rsstube-tv/pull/61
- https://github.com/sggrissom/Family-Portal/pull/227
- https://github.com/t-kigi/video-issue-for-new-iphone-and-iOS27
