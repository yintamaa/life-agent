"""Exercise the installed Hub and both kinds of Node via their normal CLIs.

The only CLI is a local test double. Its approval uses the real hook from
the assigned worker. All program/config replacements are atomic in a fresh
private directory. No account, external service or user data is needed.
"""
import base64
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

from local_process import LocalProcess

WINDOWS = os.name == "nt"


def save(path, text, mode=0o600):
    temp = path.with_suffix(".new")
    if isinstance(text, bytes):
        temp.write_bytes(text)
    else:
        temp.write_text(text, encoding="utf-8")
    temp.chmod(mode)
    temp.replace(path)


def wait(label, check):
    end = time.monotonic() + 40
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(.08)
    raise AssertionError(label)


# The fixture never executes a proposed tool call. It only records the
# decision returned by the actual PreToolUse hook.
CLI = r'''
import json, os, shlex, subprocess, sys
from pathlib import Path
if sys.argv[1] == "--version":
    print("2.1.322 (Claude Code)")
elif sys.argv[1] == "auth":
    print('{"loggedIn":true}')
else:
    with open(os.environ["TEST_CALLS"], "a") as calls:
        print(os.environ["LIFEAGENT_TASK_ID"], file=calls)
    path = Path(sys.argv[sys.argv.index("--settings") + 1])
    hook = json.loads(path.read_text())["hooks"]["PreToolUse"][0]["hooks"][0]
    assert hook["onFailure"] == "block"
    if os.name == "nt":
        assert hook["args"] == ["hook"] and hook["command"].lower().endswith(".exe")
        argv = [hook["command"], *hook["args"]]
    else:
        argv = shlex.split(hook["command"])
    req = dict(tool_name="Bash", tool_input=dict(command="echo sample"), tool_use_id="check", cwd=str(Path.cwd()))
    reply = subprocess.check_output(argv, input=json.dumps(req), text=True, timeout=60)
    decision = json.loads(reply)["hookSpecificOutput"]["permissionDecision"]
    generation = os.environ.get("TEST_EXECUTOR", "A")
    if os.name == "nt":
        with open(argv[0], "rb") as image:
            image.seek(-7, 2)
            if image.read() == b"MOKI-B!":
                generation = "B"
    print(json.dumps(dict(type="result", subtype="success", is_error=False, result=generation+":"+decision)))
'''


def check(source, root):
    root = root.resolve()
    exe, config = root / ("moki.exe" if WINDOWS else "moki"), root / "config.yaml"
    cli, node_cfg = root / ("claude.cmd" if WINDOWS else "claude"), root / "node.yaml"
    repo, added, calls = root / "repo", root / "local-only", root / "calls"
    repo.mkdir()
    added.mkdir()
    shutil.copyfile(source, exe)
    exe.chmod(0o700)
    # Keep a known-good CLI to recover even when the installed program is bad.
    admin = root / ("control.exe" if WINDOWS else "control")
    os.link(exe, admin)
    env = dict(HOME=str(root), PATH=str(root), TEST_CALLS=str(calls), LIFEAGENT_NO_OPEN="1")
    if WINDOWS:
        # A distinct PE image, observable through the actual executor hook.
        candidate = source.read_bytes() + b"MOKI-B!"
        env.update({key: os.environ[key] for key in ("SystemRoot", "COMSPEC", "PATHEXT", "TEMP", "TMP")})
        env.update(USERPROFILE=str(root), PYTHONUTF8="1", PATH=str(Path(shutil.which("node.exe")).parent))
        entry = root / "node_modules" / "fixture" / "cli.js"
        entry.parent.mkdir(parents=True)
        save(root / "fixture.py", CLI)
        save(entry, "const cp = require('node:child_process');\n"
             f"const p = cp.spawnSync({json.dumps(sys.executable)}, [{json.dumps(str(root / 'fixture.py'))}, "
             "...process.argv.slice(2)], {stdio:'inherit'}); process.exit(p.status ?? 1);")
        save(cli, 'SET "_prog=node"\n' + r'"%_prog%" "%dp0%\node_modules\fixture\cli.js" %*')
    else:
        candidate = "#!/bin/sh\nexport TEST_EXECUTOR=B\nexec " + shlex.quote(str(admin)) + ' "$@"\n'
        save(cli, "#!" + sys.executable + "\n" + CLI, 0o700)

    def install_candidate():
        # Windows maps running images. Preserve the previous file by renaming
        # it within the install directory before moving in the replacement.
        if WINDOWS:
            exe.rename(root / f"previous-{len(list(root.glob('previous-*')))}.exe")
        save(exe, candidate, 0o700)

    data = root / "data"
    data.mkdir()
    save(data / "hub-pairing.json", json.dumps(dict(
        Seed=base64.b64encode(os.urandom(32)).decode(), Peers={}, LANHost="192.0.2.1")))
    # JSON strings are also valid YAML scalars.
    fields = f"""name: desktop
claude_code: {{enabled: true, path: {json.dumps(str(cli))}}}
max_concurrent: 1
approval: {{auto_allow_tools: [], auto_allow_bash: [], timeout: 2m}}
outside: {{disabled: false, live_only: true, control: false, local_only: true}}
workspaces: [{{name: repo, path: {json.dumps(str(repo))}}}]
"""
    initial = ("listen: 127.0.0.1:0\ndata_dir: data\npush: {disabled: true}\nnode:\n  enabled: true\n"
               + "".join("  " + line for line in fields.splitlines(keepends=True)))
    save(config, initial)
    processes = []

    def start(*args):
        processes.append(LocalProcess([exe, *args], cwd=root, env=env))

    def command(op, *args, kind="hub", reject=False):
        result = subprocess.run([admin, kind, op, *args], cwd=root, env=env,
                                capture_output=True, text=True, encoding="utf-8", timeout=80)
        assert (result.returncode != 0) == reject, (op, result.stderr)
        return json.loads(result.stdout) if result.stdout else {}

    def api(path, body=None, *, origin=None):
        origin = origin or url
        request = urllib.request.Request(origin + "/api/" + path,
                json.dumps(body).encode() if body is not None else None,
                headers={"X-Lifeagent-Admin": "1", "Origin": origin,
                         "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json"})
        with opener.open(request, timeout=15) as response:
            raw = response.read()
        return json.loads(raw) if raw else None

    def workspaces(name):
        for row in api("nodes"):
            if row["name"] == name and row.get("online"):
                return {w["name"] for w in row["info"]["workspaces"]}
        return set()

    def submit(name="desktop", workspace="repo"):
        return api("tasks", dict(node=name, workspace=workspace, runtime="claude-code",
                                 instruction="approval test"))["id"]

    def approval(task):
        items = wait("waiting for approval", lambda: api("approvals?pending=1&task_id=" + task))
        assert len(items) == 1
        return items[0]["id"]

    def decide(task, allow, generation):
        api("approvals/" + approval(task), {"allow": allow})
        wait("result", lambda: api("tasks/" + task)["status"] == "idle")
        assert api("tasks/" + task)["result"] == generation + (":allow" if allow else ":deny")

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        start("-config", config)
        wait("starting hub", lambda: (data / ".hub-update/control").is_file())
        before = command("status")
        url = "http://" + before["address"]
        node = before["executor"]
        assert node["host_pid"] == before["node"]["pid"]
        assert not node["control"] and not node["history"]
        api("nodes/workspaces", dict(node="desktop", action="add", name="added", path=str(added), worktree=False))
        assert workspaces("desktop") == {"repo", "added"}
        # A private worker uses JSON RPC, unlike in-process pairs. Exercise
        # a real attachment with no projects and check that a cold Hub and a
        # fresh worker preserve both project visibility and the local boundary.
        peer_config = root / "peer.yaml"
        peer_data = root / "peer-data"
        peer_data.mkdir()
        save(peer_data / "hub-pairing.json", json.dumps(dict(
            Seed=base64.b64encode(os.urandom(32)).decode(), Peers={}, LANHost="192.0.2.1")))
        save(peer_config, "listen: 127.0.0.1:0\ndata_dir: peer-data\npush: {disabled: true}\n"
             "node:\n  enabled: true\n  name: studio\n  outside: {disabled: true}\n")
        start("-config", peer_config)
        wait("peer startup", lambda: (peer_data / ".hub-update/control").is_file())
        peer_url = "http://" + command("status", "-config", peer_config)["address"]

        def peer(action):
            return api("this-node", action, origin=peer_url)

        invitation = api("pairing", dict(Op="rotate"))["Code"]
        ask = peer(dict(Op="pair", Address=url, Code=invitation))["Requests"][0]
        received = api("pairing")["Requests"][0]
        api("pairing", dict(Op="approve", ID=received["Key"], Code=ask["Verify"]))
        known = peer(dict(Op="confirm", ID=ask["Key"], Code=received["Verify"]))
        target = next(p["ID"] for p in known["Peers"] if p["ID"] != "local")

        def switch_and_observe(destination, online):
            # An already open picker must notice a late connection, even
            # when no task or project has changed on the Hub.
            with opener.open(url + "/api/events", timeout=15) as events:
                peer(dict(Op="switch", ID=destination))
                for line in events:
                    if line.startswith(b"data: ") and json.loads(line[6:]).get("source") == "nodes":
                        if any(n["name"] == "studio" and n["online"] == online for n in api("nodes")):
                            return
            raise AssertionError("no computer update on the open stream")

        switch_and_observe(target, True)
        wait("paired worker with no projects", lambda: any(
            row["name"] == "studio" and row["online"] and not row.get("local")
            and row.get("project_access") == "ready" for row in api("nodes")))
        folders = api("nodes/projects", dict(node="studio", action="browse"))["folders"]
        assert len(folders) == 1 and folders[0]["container"]
        choice = dict(node="studio", action="create", name="first", path=folders[0]["path"])
        for _ in range(2):
            result = api("nodes/projects", choice)
            assert not result.get("workspace_access") and len(result["info"]["workspaces"]) == 1
        assert (Path(choice["path"]) / "first").is_dir()
        assert workspaces("desktop") == {"repo", "added"}
        switch_and_observe("local", False)
        wait("return to local worker", lambda: any(row["name"] == "studio" and row["online"]
             and not row["info"]["workspaces"] for row in api("nodes", origin=peer_url)))
        switch_and_observe(target, True)
        wait("restore paired project", lambda: workspaces("studio") == {"first"})
        print("PASS: paired worker selection, creation, retry and scope across Hub switches")
        one = submit()
        pending = approval(one)
        two = submit(workspace="added")
        cancelled = submit()
        assert api("tasks/" + two)["status"] == "queued"

        # Different executable with a visible marker, same private protocol.
        install_candidate()
        after = command("upgrade-node")
        assert after["current"]["sha256"] != node["current"]["sha256"]
        assert after["host_pid"] == node["host_pid"] and after["draining"][0]["tasks"] == 3
        api("tasks/" + cancelled + "/cancel", {})
        wait("cancelled", lambda: api("tasks/" + cancelled)["status"] == "cancelled")
        three = submit(workspace="added")
        assert api("tasks/" + three)["status"] == "queued"
        new = initial.replace("control: false", "control: true").replace("live_only: true", "live_only: false")
        save(config, new.replace("max_concurrent: 1", "max_concurrent: 2"))
        wait("saved configuration", lambda: command("status-node")["max_concurrent"] == 2)
        assert command("status-node")["control"] and command("status-node")["history"]
        approval(two)
        assert api("tasks/" + three)["status"] == "queued"
        hub = command("upgrade")
        assert hub["node"] == before["node"] and hub["hub"]["pid"] != before["hub"]["pid"]
        assert approval(one) == pending
        decide(one, False, "A")
        approval(three)
        rollback = command("rollback-node")
        assert rollback["current"]["sha256"] == node["current"]["sha256"]
        decide(two, True, "A")
        decide(three, False, "B")
        wait("worker retirement", lambda: not command("status-node").get("draining"))
        assert calls.read_text().splitlines() == [one, two, three]
        assert workspaces("desktop") == {"repo", "added"}

        settings = api("settings")
        keys = {"node.max_concurrent": "3", "node.approval.timeout": "3m"}
        current = api("settings", dict(version=settings["version"], values=keys))
        live = [f for f in current["fields"] if f["key"] in keys]
        assert len(live) == 2 and all(f["live"] and not f.get("pending") for f in live)
        active = command("status-node")
        assert active["max_concurrent"] == 3 and active["approval_timeout"] == "3m0s"
        keep = active["current"]
        for invalid in (new.replace("name: desktop", "name: changed"), new.replace("max_concurrent: 1", "max_concurrent: -1"),
                        new + "  unknown: value", new + "  outside: [", new.replace(json.dumps(str(cli)), json.dumps(str(root / "missing")))):
            save(config, invalid)
            assert command("reload", "-node-data", "data/node", reject=True)["current"] == keep
        save(config, new)
        assert not command("reload").get("config_error")
        save(exe, "broken", 0o700)
        assert command("upgrade-node", reject=True)["current"]["sha256"] == keep["sha256"]
        save(exe, candidate, 0o700)
        command("upgrade-node")
        assert workspaces("desktop") == {"repo", "added"}

        standalone = "hub_url: " + url + "\n" + fields.replace("desktop", "remote").replace("control: false", "control: true")
        save(node_cfg, standalone)
        exe.unlink()
        os.link(admin, exe)
        start("node", "-config", node_cfg, "-panel-port", "0")
        wait("standalone link", lambda: workspaces("remote") == {"repo"})
        st = command("status", kind="node")
        assert not st["discovery"] and not st["control"]
        four = submit("remote")
        approval(four)
        save(node_cfg, standalone.replace("max_concurrent: 1", "max_concurrent: 3"))
        assert command("reload", kind="node")["max_concurrent"] == 3
        install_candidate()
        active = command("upgrade", kind="node")
        assert active["host_pid"] == st["host_pid"] and active["current"]["sha256"] != st["current"]["sha256"]
        decide(four, True, "A")
        five = submit("remote")
        pending = approval(five)
        fresh = command("rollback", kind="node")
        # Simulate a crash of the idle replacement while the previous worker
        # still owns the approval. Only stop a child of our temporary Node.
        pid = fresh["current"]["pid"]
        host = processes[-1]
        if WINDOWS:
            parent = int(subprocess.check_output(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                        f"(Get-CimInstance Win32_Process -Filter 'ProcessId = {int(pid)}').ParentProcessId"]))
        else:
            parent = int(subprocess.check_output(["ps", "-p", str(pid), "-o", "ppid="]))
        if (host.poll() is not None or parent != host.pid or parent != fresh["host_pid"]
                or pid == active["current"]["pid"] or fresh["current"]["tasks"]):
            raise AssertionError("expected an idle child of the test Node")
        os.kill(pid, signal.SIGTERM)
        wait("worker exit", lambda: subprocess.run(
            [admin, "node", "status"], cwd=root, env=env, capture_output=True, timeout=10,
        ).returncode != 0)
        failed = command("status", kind="node", reject=True)
        assert failed["error"] and failed["rollback_available"] and approval(five) == pending
        decide(five, False, "B")
        restored = command("rollback", kind="node")
        assert restored["current"]["sha256"] == active["current"]["sha256"]
        six = submit("remote")
        decide(six, True, "B")
        assert calls.read_text().splitlines() == [one, two, three, four, five, six]
        print("PASS: configuration, upgrades, rollback, queue, approvals, grants, standalone node, worker exit")
    finally:
        for p in reversed(processes):
            p.stop()


if __name__ == "__main__":
    os.umask(0o077)
    with tempfile.TemporaryDirectory() as directory:
        check(Path(sys.argv[1] if len(sys.argv) > 1 else "bin/lifeagent"), Path(directory))
