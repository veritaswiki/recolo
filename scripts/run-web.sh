#!/usr/bin/env bash
# Launch Recolo Web Gateway backed by Recolo's persistent native Blood --rpc core.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [[ -x "$HOME/.blood/bin/blood" ]]; then
    export PATH="$HOME/.blood/bin:$PATH"
fi

if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js (>= 22) is required to run Recolo Web." >&2
    exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
    echo "Error: Node.js 22+ is required (found $(node --version))." >&2
    exit 1
fi

# Keep option parsing, binary selection and the demo vault default in one place.
exec node "$REPO_ROOT/apps/web/server.mjs" --build-if-missing "$@"
