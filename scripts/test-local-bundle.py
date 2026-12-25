"""Smoke test a local build without using the user's home, config or Hub."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

from local_process import LocalProcess


def check_agy_shell(exe, directory, env):
    """Exercise the packaged launcher with a local stand-in, never the user's CLI."""
    if os.name == "nt":
        script = subprocess.check_output([exe, "agy-shell", "powershell"], env=env, timeout=15).decode()
        assert str(exe).replace("'", "''") in script and "agy @args" in script
        return
    import pty
    cli = directory / "agy"
    cli.write_text("""#!/bin/sh
attempt=0
while test "$attempt" -lt 40; do
    for socket in pair/life-agent/"$$"-*.sock; do
        if test -S "$socket"; then echo paired > result; exit 23; fi
    done
    test "$EXPECT" = paired || break
    sleep 0.05
    attempt=$((attempt + 1))
done
echo native > result
exit 23
""")
    cli.chmod(0o700)
    env = dict(env, PATH=str(directory) + os.pathsep + env["PATH"], TERM="dumb",
               ANTIGRAVITY_CLI_CONFIG_DIR="pair")
    for shell, flags in (("zsh", ["-f"]), ("bash", ["--noprofile", "--norc"])):
        path = shutil.which(shell, path=env["PATH"])
        if not path:
            continue
        profile = subprocess.check_output([exe, "agy-shell", shell], env=env, timeout=15).decode()
        for command, want in (("agy", "paired"), ("agy --conversation sample", "paired"),
                              ("command agy", "native"), ("agy -p 'a b'", "native")):
            master, slave = pty.openpty()
            try:
                run = subprocess.run([path, *flags, "-ic", profile + "\n" + command], cwd=directory,
                                     env=dict(env, EXPECT=want), start_new_session=True,
                                     stdin=slave, stdout=slave, stderr=subprocess.PIPE, timeout=15)
                assert run.returncode == 23, (shell, command, run.stderr)
                assert (directory / "result").read_text().strip() == want, (shell, command)
                assert not list((directory / "pair/life-agent").glob("*.sock"))
            finally:
                os.close(slave)
                os.close(master)
    cli.unlink()


archive = Path(sys.argv[1]).resolve()
name = archive.stem
windows = os.name == "nt"
launch = "Start.cmd" if windows else "Start.command" if sys.platform == "darwin" else "start.sh"
program = "bin/lifeagent.exe" if windows else "bin/lifeagent"
with zipfile.ZipFile(archive, metadata_encoding="utf-8") as bundle:
    files = [i.filename for i in bundle.infolist() if not i.is_dir()]
    assert sorted(files) == sorted(name + "/" + f for f in (
        launch, *(["连接项目.command"] if sys.platform == "darwin" else []), "config.example.yaml", "docs/workflow-meego.json", program, "README.txt"
    ))
with tempfile.TemporaryDirectory(prefix="Moki 工作台 # ") as temp:
    if windows:
        with zipfile.ZipFile(archive) as bundle:
            bundle.extractall(temp)
    else:
        subprocess.run(["unzip", "-q", str(archive)], cwd=temp, check=True)
    root = Path(temp) / name
    env = {"HOME": temp, "LIFEAGENT_NO_OPEN": "1", "PATH": "/usr/bin:/bin"}
    if windows:
        env.update({key: os.environ[key] for key in ("SystemRoot", "COMSPEC", "PATHEXT", "TEMP", "TMP")})
        env.update(USERPROFILE=temp, PATH=os.pathsep.join((
            str(Path(env["SystemRoot"]) / "System32"), str(Path(shutil.which("git.exe")).parent))))
    sample = json.loads((root / "docs/workflow-meego.json").read_text())
    assert sample["providers"] == {"meegle.cli@1": ["issue.read@1"]}
    exe = root / program
    check_agy_shell(exe, Path(temp), env)
    if windows:
        # Exercise the embedded Python source and Windows interpreter selection
        # in the actual zip. Read only the tracked, synthetic offline fixture.
        sample_dir = Path(__file__).resolve().parents[1] / "pkg/traediag/testdata"
        history = Path(temp) / "历史 #1"
        shutil.copytree(sample_dir, history)
        history_env = dict(env, PATH=str(Path(sys.executable).parent) + os.pathsep + env["PATH"])
        def offline(*args):
            data = subprocess.check_output([exe, "trae", "--root", history, *args],
                                           cwd=root, env=history_env, timeout=15)
            return json.loads(data)
        assert offline("list")["sessions"][0]["id"] == "demo-1"
        assert offline("show", "demo-1")["messages"]
    cfg = root / "config.yaml"
    subprocess.run([exe, "init"], cwd=root, env=env, check=True)
    assert cfg.read_bytes() == (root / "config.example.yaml").read_bytes()
    # Check the actual archive against the sample exercised by TestOutsideStartupDefaults.
    assert cfg.read_bytes() == subprocess.check_output(["git", "show", "HEAD:config.example.yaml"], cwd=Path(__file__).resolve().parents[1])
    if not windows:
        assert cfg.stat().st_mode & 0o077 == 0
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        cfg.write_text(cfg.read_text().replace("127.0.0.1:7788", "127.0.0.1:" + str(port)))
        s.listen(1)
        attempt = subprocess.run([root / launch], cwd=temp, env=env, capture_output=True, timeout=30)
        assert attempt.returncode and "已被占用" in attempt.stderr.decode()
        assert not (root / "data").exists()
    saved = cfg.read_text()
    cfg.write_text(saved)
    http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def ready(proc):
        # The launcher reserves the port before either worker is ready.
        # A connection can succeed while the first HTTP read still times out.
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            assert proc.poll() is None
            try:
                with http.open(f"http://127.0.0.1:{port}/api/nodes", timeout=1) as response:
                    nodes = json.load(response)
                    assert len(nodes) == 1 and nodes[0]["name"] == "local" and nodes[0]["online"]
                    return nodes
            except urllib.error.HTTPError:
                raise
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                time.sleep(.1)
        raise RuntimeError("Hub did not start")

    proc = LocalProcess([root / launch], cwd=temp, env=env)
    try:
        nodes = ready(proc)
        assert nodes[0]["info"]["workspaces"] == [] and nodes[0]["info"]["runtimes"] == []
        for panel in ("pairing", "this-node"):
            request = urllib.request.Request(f"http://127.0.0.1:{port}/api/{panel}", headers={"X-Lifeagent-Admin": "1"})
            with http.open(request, timeout=2) as response:
                state = json.load(response)
                assert state["Embedded"] and not state["Requests"]
                if panel == "pairing":
                    # Fresh Hubs check private routes before any invitation. The
                    # first response can precede interface selection or probing.
                    network = state["Network"]
                    assert state["Auto"] and not state["Peers"] and not state["Address"]
                    assert not any(network.get(k) for k in ("Code", "QR", "LegacyQR", "Share", "Ready"))
                    if network.get("TailBeacon"):
                        # A local test machine can have a verified Tailscale account.
                        assert network["TailVisible"] and network["TailAvailable"] and not network["Hidden"]
                        assert len(network["TailBeacon"]) == 6
                    if network.get("Beacon"):
                        assert len(network["Beacon"]) == 6 and not network["Hidden"]
                    assert not network["Host"] or network["Host"] in network["Interfaces"]
                    assert [c["Kind"] for c in state["Checks"]] == ["lan", "tailscale", "relay"]
                    lan, tail, relay = (c["State"] for c in state["Checks"])
                    assert lan in ("checking", "online", "offline")
                    assert tail in ("checking", "online", "offline", "unconfigured")
                    assert relay == "unconfigured"
                    with http.open(f"http://127.0.0.1:{port}/api/device/info", timeout=2) as info:
                        device = json.load(info)
                        assert device["pairing"] and device["workspace"] == state["Name"] != ""
                        checks = device["checks"]
                        assert [c["Kind"] for c in checks] == ["lan", "tailscale", "relay"]
                        assert all(set(c) <= {"Kind", "State", "LatencyMS", "CheckedAt"} for c in checks)
                    with http.open(f"http://127.0.0.1:{port}/pairing", timeout=2) as page:
                        panel_html = page.read().decode()
                        assert "本机接入状态" in panel_html and "仅用于电脑节点" not in panel_html
                        assert "本机接任务" in panel_html and "切回本机" in panel_html
                        assert '<details id="addSource">' in panel_html and '<details id="sourceInfo">' in panel_html
                else:
                    assert state["Active"] == "local" and state["Status"] == "已连接"
        assert nodes[0]["workspace_access"] == ("picker" if windows or sys.platform == "darwin" else "path")
        base = f"http://127.0.0.1:{port}"
        repo = Path(temp) / "演示 #100% Git"
        nested = repo / "sub"
        nested.mkdir(parents=True)

        def git(*args):
            subprocess.run(["git", "-C", repo, *args], env=env, check=True, timeout=15)

        def workspace(action, path, expected=200, same_origin=True, name=repo.name):
            headers = {"X-Lifeagent-Admin": "1", "Origin": base, "Content-Type": "application/json"}
            if same_origin:
                headers["Sec-Fetch-Site"] = "same-origin"
            body = dict(node="local", action=action, path=str(path), name=name, worktree=True)
            request = urllib.request.Request(base + "/api/nodes/workspaces", json.dumps(body).encode(), headers)
            try:
                with http.open(request, timeout=15) as answer:
                    assert answer.status == expected
                    return json.load(answer)
            except urllib.error.HTTPError as error:
                assert error.code == expected, error
                return None

        git("init", "-q")
        workspace("add", repo, 403, same_origin=False)
        workspace("inspect", repo, 400)
        git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "init")
        workspace("inspect", nested, 400)
        project = workspace("inspect", repo)
        assert project["worktree"] and project["name"] == repo.name and repo.samefile(project["path"])
        workspace("add", project["path"])
        workspace("add", project["path"])  # A retry of the same registration is idempotent.
        workspace("add", project["path"], 409, name="alias")

        def project_request(action, path="", name=""):
            headers = {"X-Lifeagent-Admin": "1", "Origin": base, "Content-Type": "application/json",
                       "Sec-Fetch-Site": "same-origin"}
            body = dict(node="local", action=action, path=str(path), name=name)
            request = urllib.request.Request(base + "/api/nodes/projects", json.dumps(body).encode(), headers)
            with http.open(request, timeout=15) as answer:
                return json.load(answer)

        assert nodes[0]["project_access"] == "ready"
        location, = project_request("browse")["folders"]
        assert location["container"]
        projects_dir = Path(location["path"])
        (projects_dir / "existing").mkdir()
        existing, = project_request("browse", projects_dir)["folders"]
        project_request("bind", existing["path"], "existing")
        for _ in range(2):
            project_request("create", projects_dir, "新项目")

        def verify_projects(node):
            assert node["local"] and node["project_access"] == "ready"
            items = node["info"]["workspaces"]
            assert len(items) == 3
            records = {row["name"]: row for row in items}
            assert repo.samefile(records[repo.name]["path"]) and records[repo.name]["worktree"]
            for name in ("existing", "新项目"):
                assert (projects_dir / name).samefile(records[name]["path"]) and not records[name]["worktree"]

        def control(op):
            raw = subprocess.check_output([exe, "hub", op], cwd=root, env=env, timeout=30)
            return json.loads(raw)

        before = control("status")
        assert before["hub"]["entry"].endswith(".js")
        if not windows:  # cmd.exe owns the Windows batch process.
            assert before["supervisor"] == proc.pid
        assert before["node"]["pid"] != before["hub"]["pid"]
        node = control("status-node")
        assert node["host_pid"] == before["node"]["pid"]
        assert before["executor"]["current"] == node["current"]
        assert node["discovery"] and node["control"] and node["history"]
        assert not node.get("config_error") and node["max_concurrent"] == 20
        assert control("reload")["current"] == node["current"]
        changed = saved.replace("control: true", "control: false", 1)
        assert changed != saved
        cfg.write_text(changed)
        deadline = time.monotonic() + 12
        while control("status-node")["control"]:
            if time.monotonic() >= deadline:
                raise RuntimeError("Node did not reload the saved control setting")
            time.sleep(.15)
        cfg.write_text(saved)
        restored = control("reload")
        assert restored["control"] and restored["host_pid"] == node["host_pid"]
        for op in ("upgrade", "rollback"):
            after = control(op)
            assert after["node"] == before["node"] and after["supervisor"] == before["supervisor"]
            assert after["executor"]["current"] == restored["current"]
            assert after["hub"]["pid"] != before["hub"]["pid"] and after["rollback_available"]
            with http.open(f"http://127.0.0.1:{port}/api/nodes", timeout=3) as response:
                restored_node = json.load(response)[0]
                verify_projects(restored_node)
            with http.open(f"http://127.0.0.1:{port}/", timeout=3) as response:
                assert after["hub"]["entry"] in response.read().decode()
            before = after
        assert cfg.read_text() == saved
    finally:
        proc.stop()

    # Start.cmd must reopen the saved data after the entire process tree
    # has exited, including an abrupt console close on Windows.
    proc = LocalProcess([root / launch], cwd=temp, env=env)
    try:
        restored_node = ready(proc)[0]
        assert restored_node["local"] and cfg.read_text() == saved
        verify_projects(restored_node)
        current = control("status")
        assert current["hub"]["entry"] == before["hub"]["entry"] and current["node"]["pid"] != before["node"]["pid"]
    finally:
        proc.stop()
    print("PASS: startup, port recovery, pairing panels, Git and project folders, upgrade, rollback, restart")
