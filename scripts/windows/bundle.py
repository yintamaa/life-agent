"""Build a portable Windows x64 workbench on a Windows, macOS or Linux host."""
from hashlib import sha256
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[2]
NAME = "moki-windows-x64"
FILES = {
    "config.example.yaml": "config.example.yaml",
    "docs/workflow-meego.json": "docs/workflow-meego.json",
    "Start.cmd": "scripts/windows/Start.cmd",
    "README.txt": "docs/windows.md",
}


def build():
    pnpm = shutil.which("pnpm.cmd" if os.name == "nt" else "pnpm")
    if not pnpm:
        raise SystemExit("Install pnpm 9 to build the Web workbench.")
    web = ROOT / "web"
    for step in (["install", "--frozen-lockfile"], ["build"]):
        subprocess.run([pnpm, *step], cwd=web, check=True)
    (web / "dist/.gitkeep").touch()
    if not (web / "dist/index.html").is_file():
        raise SystemExit("Missing frontend assets")
    output = ROOT / "bin"
    output.mkdir(exist_ok=True)
    env = dict(os.environ, GOOS="windows", GOARCH="amd64", CGO_ENABLED="0")
    # The archive contains the public template, never a local config or database.
    with tempfile.TemporaryDirectory(dir=output) as tmp:
        exe = Path(tmp) / "lifeagent.exe"
        subprocess.run(["go", "build", "-trimpath", "-o", exe, "./cmd/lifeagent"],
                       cwd=ROOT, env=env, check=True)
        archive = Path(tmp) / (NAME + ".zip")
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
            bundle.write(exe, NAME + "/bin/lifeagent.exe")
            for dest, source in FILES.items():
                content = subprocess.check_output(["git", "show", "HEAD:" + source], cwd=ROOT)
                if dest.endswith((".cmd", ".txt")):
                    content = content.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
                if dest.endswith(".txt"):
                    content = b"\xef\xbb\xbf" + content
                bundle.writestr(NAME + "/" + dest, content)
        digest = sha256(archive.read_bytes()).hexdigest()
        archive.replace(output / archive.name)
        line = digest + "  " + archive.name
        (output / (archive.name + ".sha256")).write_bytes((line + "\n").encode("ascii"))
        print(line)


if __name__ == "__main__":
    build()
