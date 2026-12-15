#!/bin/bash
set -euo pipefail
mode=$1 arch=$2 version=$3 output=$4 dmg="$4/$5"
case "$arch" in
  arm64) cpu=arm64; app="$output/mac-arm64/Pitcht.app" ;;
  x64) cpu=x86_64; app="$output/mac/Pitcht.app" ;;
  *) exit 2 ;;
esac

verify_app() {
  local bundle="$1" info="$1/Contents/Info.plist"
  codesign --verify --deep --strict --verbose=2 "$bundle"
  test "$(lipo -archs "$bundle/Contents/MacOS/Pitcht")" = "$cpu"
  test "$(plutil -extract CFBundleIdentifier raw "$info")" = us.pitcht.app
  test "$(plutil -extract CFBundleShortVersionString raw "$info")" = "$version"
  test "$(plutil -extract CFBundleVersion raw "$info")" = "$version"
  plutil -extract NSCameraUsageDescription raw "$info" >/dev/null
  plutil -extract NSMicrophoneUsageDescription raw "$info" >/dev/null
  plutil -extract ElectronAsarIntegrity xml1 -o - "$info" >/dev/null
  if [[ "$mode" == release ]]; then
    check_signer "$bundle"
    codesign -dvv "$bundle" 2>&1 | grep -E 'flags=.*runtime' >/dev/null
    xcrun stapler validate "$bundle"
    spctl --assess --type execute --verbose=2 "$bundle"
  fi
}

check_signer() {
  local details
  details=$(codesign -dvv "$1" 2>&1)
  grep -Fqx "TeamIdentifier=$APPLE_TEAM_ID" <<<"$details"
  grep -q '^Authority=Developer ID Application:' <<<"$details"
  grep -q '^Timestamp=' <<<"$details"
}

verify_app "$app"
if [[ "$mode" == smoke ]]; then
  echo "Local package verified for $cpu $version. No installer created."
  exit 0
fi
[[ "$mode" == release ]]
codesign --verify --strict "$dmg"
check_signer "$dmg"
# electron-builder notarizes and staples the app. Also notarize the exact
# signed disk image, and check the copy users actually receive.
receipt=$(xcrun notarytool submit "$dmg" --apple-id "$APPLE_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" \
  --wait --timeout 30m --output-format json)
printf '%s' "$receipt" | plutil -extract status raw - | grep -Fx Accepted
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
codesign --verify --strict "$dmg"
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
mount_dir=$(mktemp -d)
trap 'hdiutil detach "$mount_dir" || exit 1; rmdir "$mount_dir"' EXIT
hdiutil attach -nobrowse -readonly -mountpoint "$mount_dir" "$dmg"
verify_app "$mount_dir/Pitcht.app"
cmp "$mount_dir/Pitcht.app/Contents/Resources/app.asar" "$app/Contents/Resources/app.asar"
