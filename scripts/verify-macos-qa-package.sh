#!/usr/bin/env bash
# Validate and capture the exact QA image, with an isolated library.
set -Eeuo pipefail
[[ $# == 3 ]] || { echo 'Expected: DMG architecture screenshot.png' >&2; exit 2; }
dmg=$1
arch=$2
screenshot=$3
script_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
root="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/stringnote-qa.XXXXXX")"
mount="$root/mount"
app="$root/Applications/StringNote.app"
library="$root/library"
pid=""
mounted=0
stop_app() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    for attempt in {1..10}; do
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      sleep 1
    done
    if kill -0 "$pid" 2>/dev/null; then return 1; fi
    wait "$pid" 2>/dev/null || true
    pid=""
  fi
}
cleanup() {
  stop_app || true
  if [[ "$mounted" == 1 ]]; then hdiutil detach "$mount" || true; fi
}
trap cleanup EXIT
trap 'for log in "$root"/*.log; do if [[ -f "$log" ]]; then cat "$log"; fi; done' ERR
mkdir -p "$mount" "$root/Applications" "$library"
shasum -a 256 "$dmg"
hdiutil verify "$dmg"
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount"
mounted=1
test "$(readlink "$mount/Applications")" = /Applications
ditto "$mount/StringNote.app" "$app"
hdiutil detach "$mount"
mounted=0
plist="$app/Contents/Info.plist"
plutil -lint "$plist"
test "$(uname -m)" = "$arch"
read_plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$plist"; }
test "$(read_plist CFBundleIdentifier)" = app.stringnote.desktop
test "$(read_plist LSMinimumSystemVersion)" = 13.0
test -n "$(read_plist NSMicrophoneUsageDescription)"
executable="$(read_plist CFBundleExecutable)"
test -n "$executable"
[[ "$executable" != */* ]]
test "$(lipo -archs "$app/Contents/MacOS/$executable")" = "$arch"
plutil -convert json -o - "$plist" | node "$script_dir/check-macos-document-types.mjs"
start_app() {
  XIANPU_TAURI_DATA_DIR="$library" "$app/Contents/MacOS/$executable" > "$root/$1.log" 2>&1 &
  pid=$!
  for attempt in {1..25}; do
    kill -0 "$pid" || return 1
    if [[ -s "$library/stringnote.db" ]]; then break; fi
    sleep 1
  done
  test -s "$library/stringnote.db"
  sleep 4
  kill -0 "$pid"
}
start_app first
identity="$(stat -f '%d:%i' "$library/stringnote.db")"
stop_app
test "$(sqlite3 "$library/stringnote.db" 'PRAGMA quick_check;')" = ok
start_app second
test "$(stat -f '%d:%i' "$library/stringnote.db")" = "$identity"
# Capture only the app window from the installed DMG, never the full desktop.
window_id="$(swift "$script_dir/macos-qa-window.swift" "$pid")"
[[ "$window_id" =~ ^[0-9]+$ ]]
sleep 2
/usr/sbin/screencapture -x -o -l "$window_id" "$screenshot"
test -s "$screenshot"
width="$(sips -g pixelWidth "$screenshot" | awk '/pixelWidth:/ {print $2}')"
height="$(sips -g pixelHeight "$screenshot" | awk '/pixelHeight:/ {print $2}')"
[[ "$width" -ge 480 && "$height" -ge 320 ]]
kill -0 "$pid"
# Delivery smoke only: this does not assert confirmation UI or successful score import.
printf '{}\n' > "$root/QA sample.xianpu"
open -a "$app" "$root/QA sample.xianpu"
sleep 3
kill -0 "$pid"
stop_app
test "$(sqlite3 "$library/stringnote.db" 'PRAGMA quick_check;')" = ok
printf '%s\n' 'Mounted DMG, copied app, verified document types, launched twice and captured the app window.'
