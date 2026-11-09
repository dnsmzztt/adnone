#!/bin/zsh
# Rebuilds the Safari app, installs it in the simulator, opens a page in Safari and reports
# whether Safari crashed while compiling the extension's rules.
# Usage: tests/ios-crash-check.sh <simulator-udid> [url]
set -e
UDID=$1
URL=${2:-https://www.repubblica.it/}
ROOT=${0:A:h:h}
cd "$ROOT"
node scripts/build.mjs safari
cd safari/AdNone
xcodebuild -project AdNone.xcodeproj -scheme "AdNone (iOS)" -configuration Debug \
  -destination "id=$UDID" -derivedDataPath ../build \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES build 2>&1 | grep -E "error:|BUILD"
xcrun simctl terminate "$UDID" com.apple.mobilesafari 2>/dev/null || true
xcrun simctl install "$UDID" ../build/Build/Products/Debug-iphonesimulator/AdNone.app
before=$(ls ~/Library/Logs/DiagnosticReports/MobileSafari-* 2>/dev/null | wc -l)
xcrun simctl openurl "$UDID" "$URL"
sleep 45
after=$(ls ~/Library/Logs/DiagnosticReports/MobileSafari-* 2>/dev/null | wc -l)
if [ "$after" -gt "$before" ]; then echo "CRASH: Safari crashed"; exit 1; fi
echo "OK: no Safari crash in 45s"
