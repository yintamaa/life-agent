#!/usr/bin/env bash
# Verify the APK that will actually be distributed, including its signer.
set -euo pipefail
apk=${1:?usage: android-verify.sh APK VERSION CERTIFICATE_SHA256}
version=${2:?missing version}
fingerprint=${3:?missing signing certificate SHA-256}
tools=${ANDROID_HOME:?set ANDROID_HOME}/build-tools/${BUILD_TOOLS_VERSION:-35.0.0}

"$tools/zipalign" -c 4 "$apk"
cert=$("$tools/apksigner" verify --print-certs "$apk")
actual=$(printf '%s\n' "$cert" | sed -n 's/^Signer #[0-9]* certificate SHA-256 digest: //p')
if [[ ! "$fingerprint" =~ ^[0-9a-f]{64}$ || "$actual" != "$fingerprint" ]]; then
  echo 'Unexpected signing certificate' >&2
  exit 1
fi
manifest=$("$tools/aapt" dump badging "$apk")
grep -Fq "package: name='io.github.yintamaa.lifeagent' " <<<"$manifest"
grep -Fq "versionName='$version'" <<<"$manifest"
if grep -q '^application-debuggable' <<<"$manifest"; then
  echo 'Refusing a debuggable build' >&2
  exit 1
fi
printf 'Verified life-agent %s, signing certificate SHA-256 %s\n' "$version" "$actual"
