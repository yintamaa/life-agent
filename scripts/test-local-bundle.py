"""Smoke test a local build without using the user's home, config or Hub."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

archive = Path(sys.argv[1]).resolve()
name = archive.stem
launch = "Start.command" if sys.platform == "darwin" else "start.sh"
with zipfile.ZipFile(archive) as bundle:
    files = [i.filename for i in bundle.infolist() if not i.is_dir()]
    assert sorted(files) == sorted(name + "/" + f for f in (
        launch, "config.example.yaml", "bin/lifeagent", "README.txt"
    ))
    guide = bundle.read(name + "/README.txt").decode()
    for text in (
        "停止原工作台", "可信且已有提交的 Git 根目录",
        './bin/lifeagent -open -agent codex -project "/项目根目录"',
        "独立数据", f"./{launch} 返回原工作台", "自定义配置", "手工接入",
        "其他程序或来源不明", "不要改默认 config.yaml", "127.0.0.1:7790", "-open -config",
    ):
        assert text in guide, text
    print("Bundle contents and README.txt OK")
with tempfile.TemporaryDirectory(prefix="life agent ") as temp:
    subprocess.run(["unzip", "-q", str(archive)], cwd=temp, check=True)
    root = Path(temp) / name
    env = {"HOME": temp, "LIFEAGENT_NO_OPEN": "1", "PATH": "/usr/bin:/bin"}
    exe = root / "bin/lifeagent"
    cfg = root / "config.yaml"
    subprocess.run([exe, "init"], cwd=root, env=env, check=True)
    assert cfg.read_bytes() == (root / "config.example.yaml").read_bytes()
    assert cfg.stat().st_mode & 0o077 == 0
    if sys.argv[2:] == ["--offline"]:
        print("Default initialization OK. Socket tests not run (--offline).")
        sys.exit(0)
    def check_start(command, cwd, port):
        proc = subprocess.Popen(command, cwd=cwd, env=env)
        try:
            http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for _ in range(100):
                assert proc.poll() is None
                try:
                    with http.open(f"http://127.0.0.1:{port}/api/nodes", timeout=1) as response:
                        assert json.load(response) == []
                    break
                except urllib.error.URLError:
                    time.sleep(.1)
            else:
                raise RuntimeError("Hub did not start")
        finally:
            proc.terminate()
            proc.wait(timeout=10)

    original = cfg.read_bytes()
    # A non-Hub listener stays alive throughout recovery. Only edit a separate file.
    alternate = root / "alternate.yaml"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        alternate.write_text(cfg.read_text().replace("127.0.0.1:7788", "127.0.0.1:" + str(port)))
        s.listen(1)
        attempt = subprocess.run([exe, "-config", alternate], cwd=root, env=env, capture_output=True, timeout=5)
        assert attempt.returncode and "已被占用" in attempt.stderr.decode()
        assert not (root / "data").exists()
        for text in ("自己的原工作台", "其他程序", "不要停止", "独立配置", "-config"):
            assert text in attempt.stderr.decode(), text
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            port = free.getsockname()[1]
        alternate.write_text(cfg.read_text().replace("127.0.0.1:7788", "127.0.0.1:" + str(port)))
        saved = alternate.read_text()
        check_start([exe, "-config", alternate], root, port)
        assert alternate.read_text() == saved and cfg.read_bytes() == original
        assert s.getsockname()[1] != port

    # Keep the original launcher regression in a separate extraction.
    other = Path(temp) / "launcher"
    other.mkdir()
    subprocess.run(["unzip", "-q", str(archive)], cwd=other, check=True)
    existing = other / name / "config.yaml"
    existing.write_text(saved)
    check_start([other / name / launch], temp, port)
    assert existing.read_text() == saved
