#!/usr/bin/env bash
# Use the same official release as the toolchain-relative packages in package.lock.
set -euo pipefail
cd "$(dirname "$0")/.."

# Transitive packages may omit ref, but all Blood packages must share a commit.
locked_values() {
    awk -F '"' -v key="$1:" '
        /^[[:space:]]*LockedDep[[:space:]]*[{]/ { blood = 0 }
        /^[[:space:]]*url:/ { blood = ($2 == "https://github.com/anomalyco/blood.git") }
        blood && $1 ~ ("^[[:space:]]*" key "[[:space:]]*$") { print $2 }
    ' package.lock | LC_ALL=C sort -u
}
ref=$(locked_values ref)
commit=$(locked_values commit)
if [[ ! $ref =~ ^refs/tags/v([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
    echo "Expected one official Blood release tag in package.lock" >&2
    exit 1
fi
version=${BASH_REMATCH[1]}
if [[ ! $commit =~ ^[0-9a-f]{40}$ ]]; then
    echo "Expected one official Blood commit in package.lock" >&2
    exit 1
fi

root="$PWD/build/blood"
installer=$(mktemp "${TMPDIR:-/tmp}/recolo-blood.XXXXXXXX")
trap 'rm -f -- "$installer"' EXIT
curl --proto '=https' -fsSL --retry 3 --connect-timeout 15 \
    "https://raw.githubusercontent.com/anomalyco/blood/$commit/tools/install/install.sh" -o "$installer"
sh "$installer" --version "$version" --repo anomalyco/blood --root "$root"
actual=$("$root/bin/blood" --version)
if [[ $actual != "blood $version" && $actual != "blood $version "* ]]; then
    echo "Expected Blood $version from package.lock, got $actual" >&2
    exit 1
fi
if [[ -n ${GITHUB_PATH:-} ]]; then
    echo "$root/bin" >> "$GITHUB_PATH"
else
    echo 'Use this toolchain from the repository root with export PATH="$PWD/build/blood/bin:$PATH"'
fi
