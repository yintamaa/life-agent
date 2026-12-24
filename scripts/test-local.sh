#!/usr/bin/env bash
# Run from an external worktree. Never register the machine as a runner.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -z ${GITHUB_ACTIONS:-} ]] || { echo 'Local tests only' >&2; exit 1; }
root=${MOKI_TEST_ROOT:-$(cat "$HOME/.config/moki/test-root" 2>/dev/null || true)}
[[ "$root" = /* && -d "$root" && -w "$root" ]] || { echo 'Mount the test volume and set MOKI_TEST_ROOT' >&2; exit 1; }
python3 - "$root" <<'PY'
import os, sys
volume = os.stat(sys.argv[1]).st_dev
if volume in {os.stat('/').st_dev, os.stat('/private/tmp').st_dev} or volume != os.stat('.').st_dev:
    sys.exit("Use a worktree and test directory on the same external volume")
PY
export GOTOOLCHAIN=local TMPDIR="$root/tmp" GOCACHE="${GOCACHE:-$root/go-build}"
export PATH="$root/bin:$PATH"
mkdir -p "$TMPDIR" "$root/logs"
case "${1:-all}" in
all)
    failed=0
    for step in checks web go android ios; do
        if bash scripts/test-local.sh "$step"; then
            echo "PASS $step"
        else
            echo "FAIL $step" >&2
            failed=1
        fi
    done
    exit "$failed" ;;
checks)
    python3 -m unittest discover -s scripts/ci
    python3 scripts/test-task-delivery.py
    python3 scripts/check-task-history.py --delivery-only
    python3 -m unittest discover -s site
    node --test scripts/pd-goal.test.mjs ;;
web)
    make web
    cd web
    node --experimental-strip-types --test --test-concurrency=1 tests/*.test.mjs ;;
windows-cross)
    export GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOFLAGS="${GOFLAGS:-} -p=2"
    go vet ./...
    go test -c -o /dev/null ./...
    make test-packages
    echo 'Windows x64 cross-compilation only. Run scripts/test-local-windows.py on Windows for native checks.' ;;
go)
    npm install --prefix "$root/meegle" --ignore-scripts --no-audit --no-fund @lark-project/meegle@1.0.30
    export TEST_MEEGLE_BIN="$root/meegle/node_modules/.bin/meegle"
    # macOS Unix socket paths are limited to 104 bytes. Only the link is local.
    short=$(mktemp -d /tmp/m.XXXX)
    ln -s "$TMPDIR" "$short/t"
    trap 'unlink "$short/t"; rmdir "$short"' EXIT
    export TMPDIR="$short/t" GOFLAGS="${GOFLAGS:-} -p=2"
    make test
    go test -race ./pkg/nodeupdate
    go test -race ./pkg/scheduler ./internal/config ./internal/node -run 'TestResize|TestEditorConfirmsNode|TestReload|TestFleet|TestHandoverWaits|TestOriginalWindowHandover|TestLiveConfig'
    make test-node-update ;;
android|upgrade|ios)
    [[ -f web/dist/index.html ]] || { echo "Build web first" >&2; exit 1; }
    export RUNNER_TEMP
    RUNNER_TEMP=$(mktemp -d "$TMPDIR/moki.XXXXXXXX")
    export MOKI_LOCAL_DEVICE="moki-$(basename "$RUNNER_TEMP" | cut -d. -f2)"
    if [[ $1 == ios ]]; then
        export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
        xcodebuild -checkFirstLaunchStatus || { echo 'Run open -a Xcode and complete first launch. This check does not open a window.' >&2; exit 1; }
        runtimes=$(xcrun simctl list runtimes -j)
        if ! python3 -c 'import json,sys
sys.exit(not any(r["isAvailable"] and ".iOS-" in r["identifier"]
                 for r in json.load(sys.stdin)["runtimes"]))' <<<"$runtimes"; then
            echo 'No iOS runtime. See Xcode > Settings > Components. Running Swift tests only.' >&2
            sh scripts/mobile-test.sh ios --swift-only
            echo "Swift passed. iOS build and UI tests still require an iOS runtime." >&2
            exit 1
        fi
        make ios-source
        unzip -q bin/life-agent-ios-source.zip -d "$RUNNER_TEMP"
        xcodebuild -project "$RUNNER_TEMP/life-agent-ios/ios/LifeAgent.xcodeproj" -scheme LifeAgent \
            -configuration Release -destination 'generic/platform=iOS' -derivedDataPath "$root/unsigned-build" CODE_SIGNING_ALLOWED=NO build
        test -x "$root/unsigned-build/Build/Products/Release-iphoneos/LifeAgent.app/LifeAgent"
        export IOS_DERIVED_DATA="$RUNNER_TEMP/DerivedData" IOS_SIMULATOR_ID
        IOS_SIMULATOR_ID=$(xcrun simctl create "$MOKI_LOCAL_DEVICE" "${MOKI_IPHONE:-iPhone 16}")
        trap 'xcrun simctl shutdown "$IOS_SIMULATOR_ID" || true; xcrun simctl delete "$IOS_SIMULATOR_ID"' EXIT
        sh scripts/mobile-test.sh ios
    else
        export JAVA_HOME="$root/java/Contents/Home" ANDROID_HOME="$root/sdk" ANDROID_SDK_ROOT="$root/sdk"
        export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
        export ANDROID_USER_HOME="$RUNNER_TEMP/user" ANDROID_EMULATOR_HOME="$RUNNER_TEMP/emu" ANDROID_AVD_HOME="$RUNNER_TEMP/avd"
        unset UPGRADE_TO UPGRADE_FROM
        if [[ $1 == upgrade ]]; then
            source scripts/local-upgrade.sh
        else
            (cd android && ./gradlew --no-daemon --max-workers=3 --console=plain testDebugUnitTest assembleDebug lintRelease assembleRelease)
        fi
        bash scripts/local-emulator.sh
    fi ;;
*) echo 'Expected checks, web, go, windows-cross, android, upgrade or ios' >&2; exit 2 ;;
esac
