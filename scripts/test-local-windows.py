"""Run Windows checks locally, on a dedicated NTFS volume."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


REPO = Path.cwd().resolve()
ARCHIVE = REPO / "bin/moki-windows-x64.zip"
PYTHON = (sys.executable, "-B")
GO = ("go", "test", "-p=2", "-timeout=5m", "-count=1", "-v")


def volume():
    if sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS"):
        sys.exit("Run on a local Windows x64 machine.")
    if not (REPO / "scripts/windows/bundle.py").is_file():
        sys.exit("Run in the Windows-enabled checkout.")
    path = Path(os.getenv("MOKI_TEST_ROOT", ""))
    if not path.is_absolute() or not path.is_dir():
        sys.exit("Mount the test volume and set MOKI_TEST_ROOT to an existing absolute directory.")
    root = path.resolve(strict=True)
    drive = root.drive.upper()
    if (len(drive) != 2 or drive == os.environ["SystemDrive"].upper()
            or REPO.drive.upper() != drive or root.stat().st_dev != REPO.stat().st_dev):
        sys.exit("Use a worktree and a test directory on the same external drive.")
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                    "$ErrorActionPreference='Stop'; "
                    "$v=Get-Volume -DriveLetter $env:MOKI_DRIVE; "
                    "$v | Format-Table DriveLetter, FileSystemLabel, FileSystem, SizeRemaining; "
                    "if ($v.FileSystem -ne 'NTFS') {exit 1}"],
                   env=dict(os.environ, MOKI_DRIVE=drive[0]), check=True)
    for directory in (root, REPO):
        with tempfile.NamedTemporaryFile(dir=directory) as probe:
            probe.write(b"moki")
    return root


def environment(root, tmp):
    # Do not pass provider keys, account profiles, git settings or proxy credentials.
    env = {k: os.environ[k] for k in ("SystemRoot", "SystemDrive", "WINDIR", "COMSPEC",
                                     "PATH", "PATHEXT", "PROCESSOR_ARCHITECTURE",
                                     "ProgramFiles", "ProgramFiles(x86)", "ProgramData",
                                     "NUMBER_OF_PROCESSORS") if k in os.environ}
    for key, path in dict(TMP=tmp, TEMP=tmp, TMPDIR=tmp, HOME=tmp / "home",
                          USERPROFILE=tmp / "home", APPDATA=tmp / "roaming",
                          LOCALAPPDATA=tmp / "local", GOPATH=root / "go",
                          GOCACHE=root / "go-build", npm_config_cache=root / "npm").items():
        path.mkdir(exist_ok=True)
        env[key] = str(path)
    env.update(PYTHONUTF8="1", PYTHONNOUSERSITE="1", GIT_TERMINAL_PROMPT="0",
               GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="NUL", CGO_ENABLED="0")
    return env


def check(tmp, env):
    def run(*args):
        print("+", *args, flush=True)
        subprocess.run(args, cwd=REPO, env=env, check=True)

    def cli():
        extra, prefix = tmp / "native test", tmp / "CLI test"
        run(*PYTHON, "scripts/windows/test-tools.py", extra)
        npm = shutil.which("npm.cmd")
        if not npm:
            raise FileNotFoundError("Install Node.js 22 and npm.")
        run(npm, "install", "--prefix", prefix, "--registry=https://registry.npmjs.org",
            "--no-audit", "--no-fund", "@openai/codex@0.179.0",
            "@anthropic-ai/claude-code@2.1.322", "t3@0.1.17")
        bin_dir = prefix / "node_modules/.bin"
        env.update(MOKI_TEST_CLI_BIN=str(bin_dir), MOKI_TEST_CODEX=str(bin_dir / "codex.cmd"),
                   MOKI_TEST_CLAUDE=str(bin_dir / "claude.cmd"), MOKI_TEST_NATIVE_CLIS=str(extra))
        run(*GO, "./pkg/agent", "-run", "TestWindowsInstalledCLI|TestOfficialCLITurns")

    def build():
        run(*PYTHON, "scripts/windows/bundle.py")
        expected = ARCHIVE.with_suffix(".zip.sha256").read_text("ascii").split()[0]
        with ARCHIVE.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                raise ValueError("Archive checksum mismatch")
        with zipfile.ZipFile(ARCHIVE) as archive:
            archive.extract("moki-windows-x64/bin/lifeagent.exe", tmp)

    failures = []

    def stage(name, action):
        try:
            action()
        except (OSError, subprocess.CalledProcessError, ValueError, zipfile.BadZipFile, IndexError, KeyError) as exc:
            print(f"FAIL {name} {exc}", file=sys.stderr, flush=True)
            failures.append(name)
            return False
        print(f"PASS {name}", flush=True)
        return True

    stage("processes", lambda: run(*GO, "./pkg/localpath", "./pkg/localproc", "./pkg/hubupdate",
          "./pkg/nodeupdate", "./pkg/workspace", "./pkg/sessionproject", "./pkg/pairing",
          "./pkg/mobilelink", "./internal/pairlink"))
    stage("desktop", lambda: run(*GO, "./cmd/lifeagent", "./internal/api", "./internal/node",
          "./internal/node/agyterminal", "./internal/work", "-run",
          "TestPhoneHandlerPrivileges|TestPhoneReasoningRequiresManagement|TestPhoneConnect|"
          "TestWorkspaceRegistrationIsLocal|TestWindowsOwners|TestWindowsPeer|"
          "TestWindowsChildListeners|TestAgyTerminalArgs|TestDesktopSupervisor|TestDesktopRecoveryCommands|TestT3|TestAgentEntryParity|"
          "TestHookFailsClosed|TestHookSocketLifecycle|TestRunTurnWithApproval|TestNativeTurnPermissions|TestClaudeHookPaths|TestActivity$"))
    stage("launchers", lambda: run(*GO, "./pkg/toolcmd", "./pkg/desktop", "./pkg/agent",
          "./pkg/firststart", "./pkg/traediag", "./pkg/approval", "-run",
          "TestAgyShell|TestWindowsPublicLauncher|TestWindowsTraeHints|TestWindowsArguments|TestLocalActions|"
          "TestVerifyNativeTools|TestWindowsProjectGrant|TestDecideReadOnly|TestPolicy$|TestWindowsProjectPaths|TestHookSettings"))
    stage("history", lambda: run(*PYTHON, "-m", "unittest", "discover", "-s", "pkg/traediag"))
    if stage("package", build):
        stage("start", lambda: run(*PYTHON, "scripts/test-local-bundle.py", ARCHIVE))
        stage("update", lambda: run(*PYTHON, "scripts/test-node-update.py",
                                    tmp / "moki-windows-x64/bin/lifeagent.exe"))
    stage("CLI", cli)
    if failures:
        sys.exit("Failed checks: " + ", ".join(failures))


if __name__ == "__main__":
    base = volume()
    with tempfile.TemporaryDirectory(dir=base, prefix="w-") as scratch:
        work = Path(scratch)
        check(work, environment(base, work))
