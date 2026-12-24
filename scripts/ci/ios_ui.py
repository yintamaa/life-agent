"""Watch the isolated simulator startup separately from an already running XCTest."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


class StartupTimeout(Exception):
    pass


def note(message):
    print(f"[ios +{int(time.monotonic()-START)}s] {message}", flush=True)


START = time.monotonic()


def diagnostics(device):
    note("Collecting device and XCTest process state")
    for cmd in (["xcrun", "simctl", "list", "devices", "booted"],
                ["ps", "-A", "-o", "etime,state,comm"]):
        try:
            output = subprocess.check_output(cmd, timeout=10, text=True)
            lines = [line for line in output.splitlines()
                     if device in line or any(n in line for n in ("xcodebuild", "Simulator", "testmanagerd", "LifeAgent"))]
            print("\n".join(lines[-30:]), flush=True)
        except (OSError, subprocess.SubprocessError):
            note("Diagnostic command unavailable")


def stop(process):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
    except ProcessLookupError:
        process.wait()


def watch(command, device, start, warn=300, limit=720, interval=1):
    # A pipe readline would block precisely when Xcode stops emitting events.
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "test.log"
        with path.open("wb") as output, path.open(errors="replace") as log:
            proc = subprocess.Popen(command, stdout=output, stderr=subprocess.STDOUT,
                                    start_new_session=True, env=dict(os.environ, NSUnbufferedIO="YES"))
            started = warned = failed = False
            try:
                while True:
                    code = proc.poll()
                    for line in log:
                        print(line, end="", flush=True)
                        if "Test Case " in line and " started." in line and not started:
                            started = True
                            note("First UI test started")
                        if " error: " in line or "TEST FAILED" in line:
                            failed = True
                    if code is not None:
                        if code:
                            raise subprocess.CalledProcessError(code, command)
                        if not started:
                            raise RuntimeError("Xcode returned success without a UI case")
                        return
                    elapsed = time.monotonic() - start
                    if not started and not warned and elapsed >= warn:
                        warned = True
                        diagnostics(device)
                    if not started and elapsed >= limit:
                        if failed:
                            raise RuntimeError("Xcode reported an error before startup timeout")
                        raise StartupTimeout
                    time.sleep(interval)
            finally:
                stop(proc)


def replacement(device):
    data = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "-j"], timeout=20))
    for runtime, devices in data["devices"].items():
        for d in devices:
            if d["udid"] == device:
                return subprocess.check_output(["xcrun", "simctl", "create", "Moki-CI-recovery",
                                                d["deviceTypeIdentifier"], runtime], text=True, timeout=45).strip()
    raise RuntimeError("Simulator model unavailable")


def run(device, args, directory):
    fresh = None
    original = device
    try:
        for attempt in (1, 2):
            note(f"Booting simulator, attempt {attempt}")
            boot = subprocess.Popen(["xcrun", "simctl", "bootstatus", device, "-b"], start_new_session=True)
            try:
                if attempt == 1:
                    note("Building UI tests while simulator boots")
                    subprocess.run(["xcodebuild", *args, "build-for-testing"], check=True, timeout=600)
                    note("Build and signing complete")
                start = time.monotonic()
                try:
                    boot.wait(timeout=300)
                except subprocess.TimeoutExpired:
                    diagnostics(device)
                    raise StartupTimeout
                if boot.returncode:
                    raise subprocess.CalledProcessError(boot.returncode, boot.args)
                note("Simulator ready, installing and launching tests")
                dest = "platform=iOS Simulator,id="
                options = [dest+device if arg == dest+original else arg for arg in args]
                bundle = str(directory / f"attempt-{attempt}.xcresult")
                watch(["xcodebuild", *options, "-resultBundlePath", bundle, "test-without-building"], device, start)
                note("UI tests complete")
                return
            except StartupTimeout:
                stop(boot)
                if attempt == 2 or time.monotonic()-START > 1200:
                    raise RuntimeError("UI startup timeout, no further recovery budget")
                note("Startup timeout before first test. Reusing build on a new simulator")
                fresh = replacement(device)
                device = fresh
            finally:
                stop(boot)
    finally:
        if fresh:
            for action in ("shutdown", "delete"):
                subprocess.run(["xcrun", "simctl", action, fresh], timeout=45, check=False)


if __name__ == "__main__":
    if not os.getenv("MOKI_LOCAL_DEVICE") or os.getenv("MOBILE_TEST_PLATFORM") != "ios":
        sys.exit("Disposable local simulator only")
    directory = Path(os.environ["RUNNER_TEMP"]) / "ios-diagnostics"
    directory.mkdir(exist_ok=True)
    run(sys.argv[1], sys.argv[2:], directory)
