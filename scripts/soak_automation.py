#!/usr/bin/env python3
"""Exercise a built hub on loopback with a disposable DB and a fake CLI.

Usage: python3 scripts/soak_automation.py /path/to/lifeagent --minutes 20
Uses only the Python standard library. No credentials or real IM services.
"""
import argparse
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


FAKE_CLI = r'''
import json, pathlib, sys
if "-p" not in sys.argv:
    print("mock 1")
    sys.exit()
prompt = sys.argv[sys.argv.index("-p") + 1]
mode = "--resume" if "--resume" in sys.argv else "--session-id"
session = sys.argv[sys.argv.index(mode) + 1]
tag = next(k for k in ("resident-probe", "timer-probe", "incoming-probe") if k in prompt)
with open(pathlib.Path(__file__).parent / "audit", "a") as log:
    print(tag, session, mode, file=log)
print(json.dumps({"type": "result", "session_id": session, "result": "ok " + tag}))
'''


class Hub:
    def __init__(self, binary, root):
        self.binary, self.root, self.proc = binary, root, None
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.addr = "127.0.0.1:%d" % sock.getsockname()[1]
        cli = root / "probe"
        cli.write_text("#!" + sys.executable + "\n" + FAKE_CLI)
        cli.chmod(0o700)
        (root / "config.yaml").write_text(f"""
listen: {self.addr}
data_dir: data
push: {{disabled: true}}
device:
  enabled: true
  im_apps: {{test.chat: Test}}
node:
  enabled: true
  name: probe
  outside: {{disabled: true}}
  claude_code: {{enabled: true, path: {json.dumps(str(cli))}}}
  codex: {{enabled: false}}
  workspaces: [{{name: test, path: {json.dumps(str(root))}, worktree: false}}]
agents: [{{name: worker, node: probe, workspace: test, runtime: claude-code}}]
""")

    def stop(self):
        if self.proc is not None and self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=10)

    def restart(self):
        self.stop()
        env = {"PATH": os.environ["PATH"], "HOME": str(self.root), "TMPDIR": str(self.root)}
        with open(self.root / "hub.log", "a") as output:
            self.proc = subprocess.Popen([str(self.binary)], cwd=self.root, env=env,
                                         stdout=output, stderr=subprocess.STDOUT)
        self.wait(lambda: self.api("agents"))

    def api(self, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request("http://" + self.addr + "/api/" + path, data,
                                     headers={"Content-Type": "application/json"})
        with self.http.open(req, timeout=5) as resp:
            return None if resp.status == 204 else json.load(resp)

    def wait(self, check):
        until = time.monotonic() + 20
        while time.monotonic() < until and self.proc.poll() is None:
            try:
                if result := check():
                    return result
            except urllib.error.HTTPError:
                raise
            except urllib.error.URLError:
                pass
            time.sleep(0.2)
        raise RuntimeError((self.root / "hub.log").read_text()[-800:])

    def event(self, text):
        item = dict(kind="notification", package="test.chat", app="Test", title="Test",
                    at=int(time.time() * 1000), text=text)
        for _ in range(2):
            self.api("device/ingest", {"items": [item]})

    def setup(self):
        self.restart()
        self.event("initial")
        self.cid = self.api("conversations?view=all")[0]["id"]
        self.api("templates", dict(kind="resident", name="resident", agent="worker",
                                   interval_minutes=5, prompt="resident-probe"))
        self.api("templates", dict(kind="workflow", name="timer", interval_minutes=5,
                                   steps=[dict(agent="worker", instruction="timer-probe")]))
        flow = self.api("templates", dict(kind="workflow", name="message",
                                         steps=[dict(agent="worker", instruction="review")]))
        self.api("message-rules", dict(template_id=flow["id"], conversation_id=self.cid,
                                       keyword="incoming-probe", include_bots=True))

    def cycle(self, n):
        self.event("incoming-probe %d" % n)
        assert self.api("workflow-inbox") == {self.cid: 1}
        waiting = [r for r in self.api("workflow-runs") if r["state"] == "waiting"]
        assert len(waiting) == 1 and waiting[0]["trigger"]["text"] == "incoming-probe %d" % n
        run = waiting[0]
        if n % 15 == 0:
            self.restart()
            assert self.api("workflow-inbox") == {self.cid: 1}
        path = "workflow-runs/" + run["id"]
        self.api(path + "/confirm", {"revision": run["revision"]})
        self.wait(lambda: self.api(path)["state"] == "done")
        assert self.api("workflow-inbox") == {}
        assert self.api("message-rules")[0]["triggered"] == n
        assert not any(t.get("paused") for t in self.api("templates"))
        calls = [line.split() for line in (self.root / "audit").read_text().splitlines()]
        ids = [sid for tag, sid, mode in calls if tag == "resident-probe"]
        timers = [sid for tag, sid, mode in calls if tag == "timer-probe"]
        assert len(set(ids)) <= 1 and len(set(timers)) == len(timers)
        assert len(calls) - len(ids) - len(timers) == n
        assert max(0, (n - 2) // 5) <= min(len(ids), len(timers))
        assert max(len(ids), len(timers)) <= n // 5 + 1
        with sqlite3.connect((self.root / "data/lifeagent.db").as_uri() + "?mode=ro", uri=True) as db:
            assert db.execute("PRAGMA quick_check").fetchone()[0] == "ok"
            assert not db.execute("PRAGMA foreign_key_check").fetchall()
            assert db.execute("SELECT count(*) FROM messages").fetchone()[0] == n + 1
            slots = db.execute("""SELECT json_extract(data,'$.scheduled_at') FROM workflow_runs
                                WHERE json_extract(data,'$.scheduled_at') IS NOT NULL""").fetchall()
            assert len(slots) == len(set(slots))
            assert not db.execute("SELECT id FROM workflow_runs WHERE state IN ('failed','cancelled')").fetchall()
        print(json.dumps(dict(minute=n, messages=n, timers=len(timers), resident=len(ids),
                              restarts=n // 15, utc=time.strftime("%H:%M:%S", time.gmtime()))), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--minutes", type=int, default=10)
    args = parser.parse_args()
    if args.minutes < 1 or not __debug__:
        parser.error("positive duration and Python assertions required")
    with tempfile.TemporaryDirectory(prefix="life-soak-") as tmp:
        hub = Hub(args.binary.resolve(), Path(tmp).resolve())
        try:
            hub.setup()
            start = time.monotonic()
            for minute in range(1, args.minutes + 1):
                hub.cycle(minute)
                time.sleep(max(0, start + minute * 60 - time.monotonic()))
            hub.cycle(args.minutes + 1)
        finally:
            hub.stop()


if __name__ == "__main__":
    main()
