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
        --demo|--token|--token=*)
            ;;
    esac
    i=$((i + 1))
done

if [[ "$SHOW_HELP" -eq 0 && -z "$CUSTOM_BIN" ]]; then
    RELEASE_BIN="$REPO_ROOT/build/recolo-linux-desktop"
    HEADLESS_BIN="$REPO_ROOT/build/recolo-linux"
    DEV_BIN="$REPO_ROOT/build/recolo-linux-desktop-dev"
    if [[ ! -x "$RELEASE_BIN" && ! -x "$HEADLESS_BIN" && ! -x "$DEV_BIN" ]]; then
        if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists gtk+-3.0 glib-2.0 x11 2>/dev/null; then
            echo "Native core binary not found; building desktop release binary via scripts/build-linux.sh --release..."
            "$REPO_ROOT/scripts/build-linux.sh" --release
        else
            echo "Native core binary not found (headless environment); building build/recolo-linux..."
            mkdir -p "$REPO_ROOT/build"
            "$REPO_ROOT/scripts/fetch-locked.sh"
            blood --frozen build recolo.app.main --release -o "$HEADLESS_BIN"
        fi
    fi
fi

if [[ "$SHOW_HELP" -eq 0 ]]; then
    echo "Starting Recolo Web at http://${HOST}:${PORT} (vault: ${VAULT})"
fi

exec node "$REPO_ROOT/apps/web/server.mjs" "$@"
