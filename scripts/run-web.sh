#!/usr/bin/env bash
# Launch Recolo Web Gateway backed by Recolo's persistent native Blood --rpc core.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js (>= 22) is required to run Recolo Web." >&2
    exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
    echo "Error: Node.js 22+ is required (found $(node --version))." >&2
    exit 1
fi

HOST="${RECOLO_HOST:-127.0.0.1}"
PORT="${RECOLO_PORT:-4173}"
VAULT="${RECOLO_VAULT:-$HOME/.recolo/vault}"
CUSTOM_BIN="${RECOLO_BIN:-}"
SHOW_HELP=0

args=("$@")
i=0
while [[ $i -lt ${#args[@]} ]]; do
    arg="${args[$i]}"
    case "$arg" in
        -h|--help)
            SHOW_HELP=1
            ;;
        --host)
            if [[ $((i + 1)) -lt ${#args[@]} ]]; then
                i=$((i + 1))
                HOST="${args[$i]}"
            fi
            ;;
        --host=*)
            HOST="${arg#--host=}"
            ;;
        --port)
            if [[ $((i + 1)) -lt ${#args[@]} ]]; then
                i=$((i + 1))
                PORT="${args[$i]}"
            fi
            ;;
        --port=*)
            PORT="${arg#--port=}"
            ;;
        --vault)
            if [[ $((i + 1)) -lt ${#args[@]} ]]; then
                i=$((i + 1))
                VAULT="${args[$i]}"
            fi
            ;;
        --vault=*)
            VAULT="${arg#--vault=}"
            ;;
        --bin)
            if [[ $((i + 1)) -lt ${#args[@]} ]]; then
                i=$((i + 1))
                CUSTOM_BIN="${args[$i]}"
            fi
            ;;
        --bin=*)
            CUSTOM_BIN="${arg#--bin=}"
            ;;
        --demo)
            ;;
    esac
    i=$((i + 1))
done

if [[ "$SHOW_HELP" -eq 0 && -z "$CUSTOM_BIN" ]]; then
    RELEASE_BIN="$REPO_ROOT/build/recolo-linux-desktop"
    DEV_BIN="$REPO_ROOT/build/recolo-linux-desktop-dev"
    if [[ ! -x "$RELEASE_BIN" && ! -x "$DEV_BIN" ]]; then
        echo "Native core binary not found; building release binary via scripts/build-linux.sh --release..."
        "$REPO_ROOT/scripts/build-linux.sh" --release
    fi
fi

if [[ "$SHOW_HELP" -eq 0 ]]; then
    echo "Starting Recolo Web at http://${HOST}:${PORT} (vault: ${VAULT})"
fi

exec node "$REPO_ROOT/apps/web/server.mjs" "$@"
