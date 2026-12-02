#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$ROOT/.bin" "$ROOT/runtime" "$ROOT/docs/evidence"
printf '%s\n' 'This script intentionally requires an explicit pinned FNN release URL.' 'Set FNN_RELEASE_URL and run again; no unpinned binary is downloaded.'
if [[ -z "${FNN_RELEASE_URL:-}" ]]; then exit 0; fi
curl --fail --location "$FNN_RELEASE_URL" -o "$ROOT/.bin/fnn"
chmod +x "$ROOT/.bin/fnn"
sha256sum "$ROOT/.bin/fnn" | tee "$ROOT/docs/evidence/fnn-pinned.txt"
