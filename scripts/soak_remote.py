#!/usr/bin/env python3
"""Exercise real loopback hub + standalone node, fake CLI, no external accounts.

python3 scripts/soak_remote.py /path/to/lifeagent --rounds 3 --offline 5
Each round approves one test team plan, then simulates a connection loss or
a node crash. All process groups and data belong to this temporary fixture.
"""
import argparse
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time

from soak_automation import Hub


TEAM_CLI = r'''
import json, pathlib, sys, time
if "-p" not in sys.argv:
    print("mock 1")
    sys.exit()
root = pathlib.Path(__file__).parent
prompt = sys.argv[sys.argv.index("-p") + 1]
mode = "--resume" if "--resume" in sys.argv else "--session-id"
sid = sys.argv[sys.argv.index(mode) + 1]
stage = "child" if "## 团队任务" in prompt else "summary" if "## 第 1 轮子任务" in prompt else "plan"
with (root / "calls").open("a") as f:
    print(stage, sid, file=f)
if stage == "child":
    (root / "started").touch()
    until = time.monotonic() + 600
    while not (root / "release").exists():
        if time.monotonic() > until:
            sys.exit(2)
        time.sleep(.1)
    result = "remote-report"
elif stage == "summary":
    result = "received" if "remote-report" in prompt else "missing"
else:
    result = '```team-plan\n{"subtasks":[{"agent":"remote","title":"inspect","instruction":"inspect"}]}\n```'
print(json.dumps(dict(type="result", session_id=sid, result=result)))
'''


class RemoteHub(Hub):
    remote = None

    def setup(self):
        cli = self.root / "probe"
        cli.write_text("#!" + sys.executable + "\n" + TEAM_CLI)
        config = self.root / "config.yaml"
        config.write_text(config.read_text().replace("runtime: claude-code}]",
            "runtime: claude-code}, {name: remote, node: remote, workspace: test, runtime: claude-code}]"))
        (self.root / "node.yaml").write_text(f"""
hub_url: http://{self.addr}
name: remote
data_dir: remote
outside: {{disabled: true}}
claude_code: {{enabled: true, path: {json.dumps(str(cli))}}}
codex: {{enabled: false}}
workspaces: [{{name: test, path: {json.dumps(str(self.root))}, worktree: false}}]
""")
        self.restart()
        self.start_node()
        team = self.api("templates", dict(kind="team", name="roster", agent="worker", members=["remote"]))
        flow = self.api("templates", dict(kind="workflow", name="team-flow",
                                         steps=[dict(team_id=team["id"], instruction="plan")]))
        self.flow = "templates/" + flow["id"] + "/runs"

    def start_node(self):
        env = {"PATH": os.environ["PATH"], "HOME": str(self.root), "TMPDIR": str(self.root)}
        with open(self.root / "node.log", "a") as output:
            self.remote = subprocess.Popen([str(self.binary), "node"], cwd=self.root, env=env,
                                           stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        self.wait(self.online)

    def online(self):
        return any(a["name"] == "remote" and a["available"] for a in self.api("agents"))

    def kill_node(self):
        if self.remote and self.remote.poll() is None:
            os.killpg(self.remote.pid, signal.SIGKILL)
            self.remote.wait(timeout=10)

    def replay(self, n, seconds):
        mode = ["buffered", "live", "lost"][n % 3]
        started = self.root / "started"
        release = self.root / "release"
        for path in (started, release):
            path.unlink(missing_ok=True)
        run = self.api(self.flow, {})
        path = "workflow-runs/" + run["id"]
        lead = "tasks/" + run["steps"][0]["task_id"]
        self.wait(lambda: self.api(lead)["team"]["phase"] == "plan_ready")
        self.api(lead + "/team/start?plan=" + self.api(lead)["team"]["plan_id"], {})
        self.wait(started.exists)
        child_id = self.api(lead + "/children")[0]["id"]
        child = "tasks/" + child_id
        self.wait(lambda: self.api(child)["status"] == "running")
        if mode == "lost":
            self.kill_node()
            self.wait(lambda: not self.online())
            time.sleep(seconds)
            assert self.api(path)["state"] == "running"
            self.start_node()
        else:
            self.stop()
            if mode == "buffered":
                release.touch()
                until = time.monotonic() + 10
                while time.monotonic() < until:
                    with sqlite3.connect(self.root / "remote/outbox.db") as db:
                        texts = db.execute("""SELECT json_extract(frame,'$.event.text') FROM outbox
                                    WHERE json_extract(frame,'$.task_id')=? ORDER BY seq""", (child_id,)).fetchall()
                        if ("idle",) in texts:
                            assert texts[-2:] == [("remote-report",), ("idle",)], texts
                            break
                    time.sleep(.1)
                else:
                    raise AssertionError("terminal event not queued")
            time.sleep(seconds)
            self.restart()
            # The node backs off for up to 30 seconds.
            until = time.monotonic() + 45
            while not self.online() and time.monotonic() < until:
                time.sleep(.5)
            assert self.online()
            if mode == "live":
                assert self.api(child)["status"] == "running"
                release.touch()
        self.wait(lambda: self.api(path)["state"] in ("done", "failed"))
        lost = mode == "lost"
        final = self.api(path)
        assert final["state"] == ("failed" if lost else "done"), final
        history = [r for r in self.api("workflow-runs?include=" + run["id"]) if r["id"] == run["id"]]
        assert len(history) == 1 and history[0]["state"] == final["state"]
        assert history[0]["steps"] == final["steps"]
        assert [t["id"] for t in self.api(lead + "/children")] == [child_id]
        assert self.api(child)["status"] == ("failed" if lost else "idle")
        if not lost:
            assert self.api(child)["result"] == "remote-report"
            assert final["steps"][0]["output"] == "received"
        assert self.api(lead)["result"] == ("missing" if lost else "received")
        def acknowledged():
            with sqlite3.connect(self.root / "remote/outbox.db") as db:
                return db.execute("SELECT count(*) FROM outbox").fetchone()[0] == 0
        self.wait(acknowledged)
        calls = [line.split() for line in (self.root / "calls").read_text().splitlines()]
        assert [stage for stage, _ in calls] == ["plan", "child", "summary"] * (n + 1), calls[-5:]
        assert calls[-1][1] == calls[-3][1] != calls[-2][1]
        print(json.dumps(dict(round=n + 1, mode=mode, calls=len(calls), state=self.api(path)["state"],
                              utc=time.strftime("%H:%M:%S", time.gmtime()))), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--offline", type=int, default=5)
    args = parser.parse_args()
    if args.rounds < 1 or not 0 <= args.offline <= 480 or not __debug__:
        parser.error("positive rounds, offline 0–480 seconds and Python assertions required")
    with tempfile.TemporaryDirectory(prefix="life-remote-") as tmp:
        hub = RemoteHub(args.binary.resolve(), Path(tmp).resolve())
        try:
            hub.setup()
            for n in range(args.rounds):
                hub.replay(n, args.offline)
        except Exception:
            print((hub.root / "hub.log").read_text()[-900:], file=sys.stderr)
            if (hub.root / "node.log").exists():
                print((hub.root / "node.log").read_text()[-900:], file=sys.stderr)
            raise
        finally:
            hub.kill_node()
            hub.stop()


if __name__ == "__main__":
    main()
