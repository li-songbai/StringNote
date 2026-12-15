#!/usr/bin/env bash
# Verify the exact signed disk image intended for direct distribution. No publishing.
set -euo pipefail

usage() {
  printf 'Usage: bash scripts/verify-macos-release.sh <StringNote.dmg> <arm64|x86_64>\n'
}
fail() {
  printf 'macOS release verification failed: %s\n' "$*" >&2
  exit 1
}

if [[ $# -eq 1 && $1 == --help ]]; then usage; exit 0; fi
if [[ $# -ne 2 ]]; then usage >&2; exit 2; fi
case "$2" in arm64|x86_64) arch=$2 ;; *) fail "unsupported architecture: $2" ;; esac
[[ "$(uname -s)" == Darwin ]] || fail "run this check on macOS"
[[ -f "$1" && "$1" == *.dmg ]] || fail "missing disk image: $1"
dmg="$(cd -- "$(dirname -- "$1")" && pwd -P)/$(basename -- "$1")"

hdiutil verify "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"

scratch="$(mktemp -d)"
mountpoint="$scratch/mount"
entitlements="$scratch/entitlements.plist"
mkdir "$mountpoint"
mounted=0
cleanup() {
  if [[ $mounted == 1 ]]; then hdiutil detach "$mountpoint" >/dev/null || return; fi
  rm -f "$entitlements"
  rmdir "$mountpoint" "$scratch"
}
trap cleanup EXIT
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mountpoint"
mounted=1
app="$mountpoint/StringNote.app"
plist="$app/Contents/Info.plist"
[[ -f "$plist" ]] || fail "StringNote.app is missing"
plutil -lint "$plist"
script_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
plutil -convert json -o - "$plist" | node "$script_dir/check-macos-document-types.mjs"
read_plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$plist"; }
[[ "$(read_plist CFBundleIdentifier)" == 'app.stringnote.desktop' ]] || fail "unexpected bundle identifier"
[[ "$(read_plist LSMinimumSystemVersion)" == '13.0' ]] || fail "unexpected minimum macOS version"
[[ -n "$(read_plist NSMicrophoneUsageDescription)" ]] || fail "microphone usage description is missing"
executable="$(read_plist CFBundleExecutable)"
[[ -n "$executable" && "$executable" != */* ]] || fail "invalid executable name"
[[ "$(lipo -archs "$app/Contents/MacOS/$executable")" == "$arch" ]] || fail "unexpected executable architecture"

codesign --verify --deep --strict --verbose=2 "$app"
signature="$(codesign --display --verbose=4 "$app" 2>&1)"
grep -q '^Authority=Developer ID Application:' <<<"$signature" || fail "Developer ID Application signature is missing"
grep -Eq '^TeamIdentifier=[A-Z0-9]{10}$' <<<"$signature" || fail "signing team is missing"
grep -q 'flags=.*runtime' <<<"$signature" || fail "Hardened Runtime is missing"
codesign -d --entitlements - "$app" >"$entitlements"
audio="$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.device.audio-input' "$entitlements")"
[[ "$audio" == true ]] || fail "the signed app is missing the Audio Input entitlement"
spctl --assess --type execute --verbose=2 "$app"
shasum -a 256 "$dmg"
printf 'Verified signed and notarized StringNote for %s. Real-device functional testing is still required.\n' "$arch"
