import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch, Mock

import ios_ui
import mobile_scope as scope


class Selection(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        cwd = os.getcwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(self.tmp.name)
        scope.git("init", "-q")
        self.prev = self.commit("ios/code", "one")
        self.head = self.commit("tasks/context/TASK-1.md", "notes")
        self.row = dict(id=44, event="push", head_branch="main", head_repository={"full_name":"a/b"},
                        path=".github/workflows/task-delivery.yml", head_sha=self.prev,
                        status="completed", conclusion="success")
        self.jobs = [dict(name=n, head_sha=self.prev, conclusion="success",
                          steps=[dict(name=step, conclusion="success")])
                     for n,step in [("android","Verify paired Android WebView on an isolated emulator"),
                                    ("ios","Run sh scripts/mobile-test.sh ios")]]

    def commit(self, path, data):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text(data)
        scope.git("add", ".")
        scope.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                  "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
        return scope.git("rev-parse", "HEAD").decode().strip()

    def decide(self, **kw):
        event = dict(before=self.prev, after=self.head)
        event.update(kw)
        return scope.plan(event, self.head, "a/b", lambda path: {
            "workflow_runs":[self.row], "jobs": self.jobs, **self.row}, wait=lambda _: None)

    def test_only_verified(self):
        self.assertEqual(self.decide(), (44,self.prev))
        self.assertIsNone(self.decide(forced=True))
        self.assertIsNone(self.decide(before="0"*40))
        for field, value in [("conclusion","failure"),("status","queued"),("event","pull_request"),
                             ("head_branch","dev"),("path","other.yml"),("head_repository",{"full_name":"a/c"})]:
            with patch.dict(self.row, {field:value}):
                self.assertIsNone(self.decide())
        for field,value in [("conclusion","skipped"),("steps",[]),("head_sha",self.head)]:
            with patch.dict(self.jobs[0],{field:value}):
                self.assertIsNone(self.decide())

    def test_full_range(self):
        base = self.prev
        for name in ["ios/app","docs/ios.md","android/code","web/ui","tasks/data.json",
                     ".github/workflows/task-delivery.yml","scripts/mobile-test.sh","tasks/not.md\nx"]:
            self.head = self.commit(name, "code")
            self.assertFalse(scope.records_only(base,self.head))
            base = self.head
        self.head = self.commit("tasks/TASKLIST.md","docs after code")
        self.assertIsNone(self.decide())
        self.assertFalse(scope.records_only(self.head,base))

    def test_chain_and_pending(self):
        middle = self.head
        self.head = self.commit("tasks/TASKLIST.md","more")
        first = dict(self.row,id=45,head_sha=middle,status="in_progress")
        api = Mock(side_effect=[{"workflow_runs":[first,self.row]},dict(first,status="completed"),
                                 {"jobs":[dict(j,conclusion="skipped") for j in self.jobs]},
                                 {"jobs":self.jobs}])
        wait = Mock()
        self.assertEqual(scope.plan(dict(before=middle,after=self.head),self.head,"a/b",api,wait),(44,self.prev))
        wait.assert_called_once_with(30)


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
