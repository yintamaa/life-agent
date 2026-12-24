#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out="$RUNNER_TEMP/snapshot"
mkdir -p "$out"
sdk="$ANDROID_HOME/platforms/android-35/android.jar"
tools="$ANDROID_HOME/build-tools/34.0.0"
javac --release 17 -classpath "$sdk" -d "$out" Snapshot.java
"$tools/d8" --lib "$sdk" --min-api 34 --output "$out" "$out/local/moki/snapshot/Snapshot.class"
"$tools/aapt" package -f -M AndroidManifest.xml -I "$sdk" -F "$out/test.apk"
cd "$out"
trap 'rm -f test.jks' EXIT
zip -q test.apk classes.dex
"$tools/zipalign" -f 4 test.apk aligned.apk
keytool -genkeypair -keystore test.jks -storepass android -keypass android -alias test \
    -keyalg EC -groupname secp256r1 -dname CN=LocalTest -validity 2
"$tools/apksigner" sign --ks test.jks --ks-pass pass:android --out snapshot.apk aligned.apk
