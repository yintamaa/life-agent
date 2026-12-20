#!/bin/sh
# No signing, deployment or provisioning. Select an installed simulator at run time.
set -eu
cd "$(dirname "$0")/.."
swift test --package-path ios
device="${IOS_SIMULATOR_ID:-$(xcrun simctl list devices available -j | python3 -c '
import json,sys
devices=json.load(sys.stdin)["devices"]
print(next((d["udid"] for r in sorted(devices, reverse=True) if ".iOS-" in r
            for d in devices[r] if d["name"].startswith("iPhone") and d["isAvailable"]), ""))')}"
if [ -z "$device" ]; then
  echo "Install an iOS simulator runtime in Xcode Settings > Components." >&2
  exit 1
fi
xcodebuild -project ios/LifeAgent.xcodeproj -scheme LifeAgent -configuration Debug \
  -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
  -derivedDataPath "${IOS_DERIVED_DATA:-ios/DerivedData}" \
  CODE_SIGNING_ALLOWED=NO test
