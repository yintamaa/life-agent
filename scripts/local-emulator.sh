#!/usr/bin/env bash
# Use a fresh AVD and a private adb server. Never take over an existing device.
set -euo pipefail
name=${MOKI_LOCAL_DEVICE:?}
[[ "$name" =~ ^moki-[[:alnum:]]+$ && "$ANDROID_AVD_HOME" == "$RUNNER_TEMP/avd" ]]
mkdir -p "$ANDROID_USER_HOME" "$ANDROID_EMULATOR_HOME" "$ANDROID_AVD_HOME"
avd="$ANDROID_AVD_HOME/$name.avd"
mkdir "$avd"
image=system-images/android-35/default/arm64-v8a
test -f "$ANDROID_HOME/$image/system.img"
printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-35\n' "$avd" > "$ANDROID_AVD_HOME/$name.ini"
cat > "$avd/config.ini" <<CONFIG
AvdId=$name
avd.ini.displayname=$name
abi.type=arm64-v8a
hw.cpu.arch=arm64
hw.cpu.ncore=2
hw.ramSize=2048
hw.lcd.width=1080
hw.lcd.height=2400
hw.lcd.density=420
hw.keyboard=yes
hw.gpu.enabled=yes
hw.gpu.mode=auto
disk.dataPartition.size=4G
image.sysdir.1=$image/
tag.id=default
tag.display=Default
CONFIG
port=$(python3 -c 'import socket
with socket.socket() as s:
    s.bind(("127.0.0.1",0))
    print(s.getsockname()[1])')
export ANDROID_ADB_SERVER_PORT="$port" ADB_SERVER_SOCKET="tcp:$port"
# Reserve a distinct console/adb pair for this run. Recheck the AVD
# identity before sending any input in case another process won the race.
console=$(python3 -c 'import random, socket
for p in random.sample(range(5554, 5585, 2), 16):
    try:
        with socket.socket() as console, socket.socket() as adb:
            console.bind(("127.0.0.1", p))
            adb.bind(("127.0.0.1", p+1))
            print(p)
            break
    except OSError:
        continue
else:
    raise SystemExit("No available local Android emulator port pair")')
export MOKI_EMULATOR_SERIAL="emulator-$console"
adb start-server
pid=
cleanup() {
    if [[ -n $pid ]]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    adb kill-server || true
    python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$avd"
}
trap cleanup EXIT
emulator -avd "$name" -port "$console" -no-window -no-boot-anim -no-audio -no-snapshot -gpu swiftshader_indirect >"$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
bash scripts/android-ui/build.sh
for ((i=0; i<120; i++)); do
    kill -0 "$pid" || { tail -40 "$RUNNER_TEMP/emulator.log"; exit 1; }
    if adb -s "$MOKI_EMULATOR_SERIAL" shell getprop sys.boot_completed 2>/dev/null | grep -q 1; then break; fi
    sleep 2
done
adb -s "$MOKI_EMULATOR_SERIAL" shell getprop sys.boot_completed | grep -q 1
adb -s "$MOKI_EMULATOR_SERIAL" emu avd name | tr -d '\r' | tee "$RUNNER_TEMP/avd-name" | grep -Fx "$name"
adb -s "$MOKI_EMULATOR_SERIAL" shell input keyevent KEYCODE_WAKEUP
adb -s "$MOKI_EMULATOR_SERIAL" shell wm dismiss-keyguard
sh scripts/mobile-test.sh android
