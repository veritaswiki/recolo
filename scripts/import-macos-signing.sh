#!/usr/bin/env bash
# GitHub-hosted macOS runners only. Refuse a partial Apple setup. Leave only
# the ephemeral keychain for the packaging step, never the imported P12.
set -euo pipefail
set +x
if [[ ${RUNNER_OS:-} != macOS || ${GITHUB_ACTIONS:-} != true ]]; then
  echo "Use this import only in the macOS release workflow." >&2
  exit 2
fi
count=0
for name in APPLE_DEVELOPER_ID APPLE_CERT_P12_BASE64 APPLE_CERT_PASSWORD APPLE_ID APPLE_TEAM_ID APPLE_APP_PASSWORD; do
  if [[ -n ${!name:-} ]]; then count=$((count + 1)); fi
done
if [[ $count == 0 ]]; then
  echo "Apple Developer ID not configured. Ad hoc only, no notarization."
  echo 'notarized=0' >> "$GITHUB_OUTPUT"
  exit 0
fi
if [[ $count != 6 || $APPLE_DEVELOPER_ID != "Developer ID Application: "*" ($APPLE_TEAM_ID)" ]]; then
  echo "Incomplete or inconsistent Apple signing configuration. Refusing to downgrade to ad hoc." >&2
  exit 1
fi
umask 077
keychain="$RUNNER_TEMP/recolo-signing.keychain-db"
password=$(openssl rand -hex 24)
cert=$(mktemp "$RUNNER_TEMP/recolo-cert.XXXXXXXX")
trap 'rm -f "$cert"' EXIT
printf '%s' "$APPLE_CERT_P12_BASE64" | base64 -D > "$cert"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 5400 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$cert" -P "$APPLE_CERT_PASSWORD" -T /usr/bin/codesign -f pkcs12 -k "$keychain" >/dev/null
security list-keychains -d user -s "$keychain"
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" >/dev/null
if ! security find-identity -v -p codesigning "$keychain" | grep -F "\"$APPLE_DEVELOPER_ID\"" >/dev/null; then
  echo "No valid Developer ID Application signing identity for this team" >&2
  exit 1
fi
echo 'notarized=1' >> "$GITHUB_OUTPUT"
