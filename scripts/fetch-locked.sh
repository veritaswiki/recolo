#!/usr/bin/env bash
# Frozen mode cannot populate missing provenance receipts, even in Blood 0.0.26.
# Allow a first download in an isolated copy of the manifests only. Even a
# failed fetch or unexpected lockfile rewrite must leave the checkout intact.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
temp=$(mktemp -d "${TMPDIR:-/tmp}/recolo-fetch.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
if blood --frozen pkg fetch --offline >"$temp/cached.log" 2>&1; then
    cat "$temp/cached.log"
    exit 0
fi
echo "Checking the locked dependencies in a temporary workspace..." >&2
cp workspace.blood package.lock "$temp/"
for file in apps/desktop/package.blood pkg/*/package.blood; do
    mkdir -p "$temp/${file%/*}"
    cp "$file" "$temp/$file"
done
(cd "$temp" && blood pkg fetch)
if ! cmp -s package.lock "$temp/package.lock"; then
    echo 'Dependency resolution changed the temporary lockfile. Original left untouched.' >&2
    exit 1
fi
blood --frozen pkg fetch --offline
