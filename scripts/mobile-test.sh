#!/bin/sh
# Isolated emulator test only. Never run against a user's existing device.
set -eu
cd "$(dirname "$0")/.."
[ -n "${MOKI_LOCAL_DEVICE:-}" ] || { echo "Use make test-local"; exit 1; }
export MOBILE_TEST_PLATFORM="${1:?ios or android}"
case "$MOBILE_TEST_PLATFORM" in ios|android) ;; *) exit 2 ;; esac
[ -f web/dist/index.html ] || { echo "Build web first"; exit 1; }
tmp=$(mktemp -d "${TMPDIR:-/tmp}/life-mobile.XXXXXXXX")
pid=
cleanup() {
  if [ -n "$pid" ]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  if [ -f "$tmp/hub.log" ]; then tail -40 "$tmp/hub.log"; fi
  rm -f "$tmp/mobile.test" "$tmp/hub.log"
  rmdir "$tmp"
}
trap cleanup EXIT
go test -c -tags mobiletest -o "$tmp/mobile.test" ./internal/pairlink
"$tmp/mobile.test" -test.v -test.run '^TestPhoneSimulator$' -test.timeout=30m >"$tmp/hub.log" 2>&1 &
pid=$!
for _ in $(seq 1 100); do
  if grep -q "Simulator receiver ready" "$tmp/hub.log"; then break; fi
  kill -0 "$pid" || exit 1
  sleep 0.1
done
grep -q "Simulator receiver ready" "$tmp/hub.log"
if [ "$MOBILE_TEST_PLATFORM" = ios ] && [ "${2:-}" = --swift-only ]; then
  xcrun swift test --package-path ios
  exit 0
fi
case "$MOBILE_TEST_PLATFORM" in
  ios) sh scripts/ios-test.sh ;;
  android) "${PYTHON:-python3}" scripts/android-emulator-test.py "$(awk '/Simulator receiver ready/{print $NF}' "$tmp/hub.log")" ;;
esac
grep -q "Simulator test device paired" "$tmp/hub.log"
