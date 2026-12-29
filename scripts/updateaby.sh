#!/usr/bin/env bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title updateaby
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.icon 🎬
# @raycast.packageName Aby

# Documentation:
# @raycast.description Convert incoming movies in ~/Movies/aby-incoming (Apple Silicon VideoToolbox) and upload to Aby on Wasabi with TMDB posters & VTT subtitles
# @raycast.author Luciano Azzigotti

set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec python3 /Users/zztt/projects/packages/aby/scripts/ingest-aby-movies.py "$@"
