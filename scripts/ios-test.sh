#!/bin/sh
# Xcode's local simulator signature supplies the application identifier for
# Keychain. No development team, device provisioning or distribution signing.
set -eu
cd "$(dirname "$0")/.."
swift test --package-path ios
sdk=$(xcrun --sdk iphonesimulator --show-sdk-version)
device="${IOS_SIMULATOR_ID:-$(xcrun simctl list devices available -j | python3 -c '
import json,sys
devices=json.load(sys.stdin)["devices"]
def version(v):
    return tuple(map(int, v.replace(".", "-").split("-")[:2]))
runtimes=sorted((r for r in devices if ".iOS-" in r and version(r.split(".iOS-")[-1]) <= version(sys.argv[1])),
                key=lambda r: version(r.split(".iOS-")[-1]), reverse=True)
print(next((d["udid"] for r in runtimes for d in devices[r] if d["name"].startswith("iPhone") and d["isAvailable"]), ""))' "$sdk")}"
if [ -z "$device" ]; then
  echo "Install an iOS simulator runtime in Xcode Settings > Components." >&2
  exit 1
fi
conditions=DEBUG
if [ "${MOBILE_TEST_PLATFORM:-}" = ios ]; then conditions="DEBUG MOBILE_INTEGRATION"; fi
set -- -project ios/LifeAgent.xcodeproj -scheme LifeAgent -configuration Debug \
  -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
  -derivedDataPath "${IOS_DERIVED_DATA:-ios/DerivedData}" \
  SWIFT_ACTIVE_COMPILATION_CONDITIONS="$conditions" CODE_SIGN_IDENTITY="-" DEVELOPMENT_TEAM=""
if [ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOBILE_TEST_PLATFORM:-}" = ios ]; then
  exec python3 scripts/ci/ios_ui.py "$device" "$@"
fi
exec xcodebuild "$@" test
