#!/usr/bin/env bash
# Run interactively as a repository administrator, outside of Actions.
set -euo pipefail
set +x
umask 077
repo=veritaswiki/recolo
if [[ $# != 2 || ( $1 != sparkle && $1 != apple ) || ! -s $2 || -L $2 ]]; then
  echo "Usage: $0 sparkle PATH_TO_EXISTING_UPDATE_SEED | apple PATH_TO_DEVELOPER_ID_P12" >&2
  exit 2
fi
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  echo "Use an administrator's trusted terminal, not a CI job." >&2
  exit 2
fi
input=$2
# Confirm the active session can access the repository's Actions secrets before
# reading any credential. Never transmit secrets over an untrusted custom host.
export GH_HOST=github.com
gh api "repos/$repo/actions/secrets/public-key" --silent
if [[ $1 == sparkle ]]; then
  python3 -B "$(dirname "$0")/update_feed.py" check-key < "$input"
  gh secret set SPARKLE_PRIVATE_KEY --repo "$repo" < "$input"
  echo "Recolo update key registered."
  exit 0
fi

if [[ $(uname -s) != Darwin || ! -t 0 ]]; then
  echo "Use an interactive Mac terminal with the Developer ID identity in Keychain." >&2
  exit 2
fi
read -r -p 'Developer ID Application identity (including team in parentheses): ' identity
[[ $identity =~ ^Developer\ ID\ Application:\ .+\ \(([A-Z0-9]{10})\)$ ]] || {
  echo 'Expected Developer ID Application: Your Name (TEAMID1234)' >&2
  exit 1
}
team=${BASH_REMATCH[1]}
read -r -s -p 'P12 export password: ' password; echo
[[ -n "$password" ]]
# Only inspect the public certificate. Compare with the valid signing identity
# already installed on this Mac. GitHub's temporary keychain verifies the pair.
fingerprint=$(openssl pkcs12 -in "$input" -clcerts -nokeys -passin fd:3 3<<< "$password" |
  openssl x509 -noout -fingerprint -sha1 | cut -d= -f2 | tr -d ':')
[[ $fingerprint =~ ^[0-9A-Fa-f]{40}$ ]]
security find-identity -v -p codesigning | grep -F "$fingerprint \"$identity\"" >/dev/null || {
  echo 'The P12 certificate does not match a valid identity in this Mac’s keychain.' >&2
  exit 1
}
read -r -p 'Apple Account email: ' account
read -r -s -p 'App-specific password for notarytool (never your account password): ' notary; echo
[[ $account == *@* && $notary =~ ^[a-zA-Z0-9]{4}(-[a-zA-Z0-9]{4}){3}$ ]] || {
  echo 'Please check the account email and app-specific password format.' >&2
  exit 1
}
# Validate authorization first. Do not write Apple secrets if authentication fails.
xcrun notarytool history --apple-id "$account" --team-id "$team" --password "$notary" >/dev/null
printf '%s' "$identity" | gh secret set APPLE_DEVELOPER_ID --repo "$repo"
printf '%s' "$team" | gh secret set APPLE_TEAM_ID --repo "$repo"
printf '%s' "$account" | gh secret set APPLE_ID --repo "$repo"
printf '%s' "$notary" | gh secret set APPLE_APP_PASSWORD --repo "$repo"
printf '%s' "$password" | gh secret set APPLE_CERT_PASSWORD --repo "$repo"
base64 < "$input" | tr -d '\n' | gh secret set APPLE_CERT_P12_BASE64 --repo "$repo"
echo 'Apple credentials registered. Verify a full signed test build before the next release.'
