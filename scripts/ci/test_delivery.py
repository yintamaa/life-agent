import os
import runpy
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import ios_ui


class LocalDelivery(unittest.TestCase):
    def reject(self, **env):
        result = subprocess.run(["bash", "scripts/test-local.sh", "checks"],
                                env={**os.environ, "GITHUB_ACTIONS": "", **env},
                                capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        return result.stderr

    def test_no_hosted_runner(self):
        self.assertIn("Local tests only", self.reject(GITHUB_ACTIONS="true"))

    def test_no_missing_volume_fallback(self):
        with tempfile.TemporaryDirectory() as root:
            missing = Path(root) / "missing"
            self.assertIn("Mount the test volume", self.reject(MOKI_TEST_ROOT=str(missing)))
            self.assertFalse(missing.exists())

    def test_windows_rejects_hosted_runner(self):
        result = subprocess.run([sys.executable, "scripts/test-local-windows.py"],
                                env={**os.environ, "GITHUB_ACTIONS": "true"},
                                capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("local Windows", result.stderr)

    def test_windows_temporary_profile(self):
        script = runpy.run_path("scripts/test-local-windows.py")
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ, {
                "HOME": "existing", "USERPROFILE": "existing", "CODEX_HOME": "existing",
                "ANTHROPIC_API_KEY": "unused", "GIT_ASKPASS": "existing"}, clear=True):
            root = Path(d)
            tmp = root / "scratch"
            env = script["environment"](root, tmp)
            self.assertFalse({"CODEX_HOME", "ANTHROPIC_API_KEY", "GIT_ASKPASS"} & env.keys())
            for key in ("HOME", "USERPROFILE", "TMP", "TEMP", "APPDATA", "LOCALAPPDATA"):
                self.assertTrue(Path(env[key]).is_relative_to(tmp))
            for key in ("GOCACHE", "GOPATH", "npm_config_cache"):
                self.assertTrue(Path(env[key]).is_relative_to(root))

    def test_android_needs_explicit_emulator(self):
        result = subprocess.run([sys.executable, "scripts/android-emulator-test.py"],
                                env={**os.environ, "MOKI_EMULATOR_SERIAL": "unrelated"},
                                capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("temporary emulator", result.stderr)

    def test_device_guard(self):
        result = subprocess.run(["sh", "scripts/mobile-test.sh", "android"],
                                env={**os.environ, "MOKI_LOCAL_DEVICE": ""},
                                capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("make test-local", result.stdout)


class Watch(unittest.TestCase):
    @patch.object(ios_ui,"diagnostics")
    def test_silent_process(self, diag):
        with self.assertRaises(ios_ui.StartupTimeout):
            ios_ui.watch([sys.executable,"-c","import time;time.sleep(10)"],"fake",time.monotonic(),0,.1,.01)
        diag.assert_called_once()

    def test_case_disarms_timer_and_failure_surfaces(self):
        cmd = [sys.executable,"-uc","import time;print('Test Case demo started.');time.sleep(.5)"]
        ios_ui.watch(cmd,"fake",time.monotonic(),.3,.3,.01)
        with self.assertRaises(subprocess.CalledProcessError):
            ios_ui.watch([sys.executable,"-c","raise SystemExit(65)"],"fake",time.monotonic(),interval=.01)
        with self.assertRaises(RuntimeError):
            ios_ui.watch([sys.executable,"-c","pass"],"fake",time.monotonic(),interval=.01)

    @patch.object(ios_ui,"replacement",return_value="new")
    @patch.object(ios_ui,"watch",side_effect=[ios_ui.StartupTimeout,None])
    @patch.object(ios_ui.subprocess,"run")
    @patch.object(ios_ui.subprocess,"Popen")
    def test_retry_reuses_build(self, process, run, watch, create):
        process.return_value.returncode=0
        ios_ui.run("old",["-destination","platform=iOS Simulator,id=old"],Path("."))
        self.assertEqual(watch.call_count,2)
        self.assertIn("platform=iOS Simulator,id=new",watch.call_args.args[0])
        self.assertEqual(sum("build-for-testing" in c.args[0] for c in run.call_args_list),1)
        self.assertEqual(run.call_args.args[0][-2:],["delete","new"])
