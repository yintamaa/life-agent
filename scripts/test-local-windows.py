"""Native Windows validation for a local external NTFS checkout of Moki."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def run(*args):
    print("+", *args, flush=True)
    subprocess.run(args, check=True)


def main():
    if sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS"):
        sys.exit("Run on a local Windows machine or local Windows VM")
    work = Path.cwd().resolve()
    if not (work / "scripts/windows/bundle.py").is_file():
        sys.exit("Run in the Windows-enabled checkout")
    root = Path(os.environ["MOKI_TEST_ROOT"]).resolve(strict=True)
    if not root.is_dir() or not root.drive or work.drive != root.drive or (
        root.drive.upper() == os.environ["SystemDrive"].upper()
    ):
        sys.exit("Use a dedicated test directory and worktree on the same external NTFS volume")
    run("powershell.exe", "-NoProfile", "-Command",
        "$ErrorActionPreference='Stop'; $v=Get-Volume -DriveLetter (Get-Item -LiteralPath .).PSDrive.Name; "
        "$v | Format-Table DriveLetter,FileSystemLabel,FileSystem,SizeRemaining; "
        "if ($v.FileSystem -ne 'NTFS') {throw 'NTFS required'}")
    for directory in (work, root):
        with tempfile.NamedTemporaryFile(dir=directory):
            pass
    os.environ.setdefault("GOCACHE", str(root / "go-build"))
    with tempfile.TemporaryDirectory(dir=root, prefix="moki-") as tmp:
        os.environ.update(TEMP=tmp, TMP=tmp, TMPDIR=tmp, PYTHONUTF8="1")
        native = Path(tmp) / "native test"
        prefix = Path(tmp) / "CLI test"
        cli = prefix / "node_modules/.bin"
        run(sys.executable, "scripts/windows/test-tools.py", native)
        run(shutil.which("npm.cmd") or "npm.cmd", "install", "--prefix", prefix,
            "--no-audit", "--no-fund", "@openai/codex@0.179.0",
            "@anthropic-ai/claude-code@2.1.322", "t3@0.1.17")
        os.environ.update(MOKI_TEST_NATIVE_CLIS=str(native), MOKI_TEST_CLI_BIN=str(cli),
                          MOKI_TEST_CODEX=str(cli / "codex.cmd"),
                          MOKI_TEST_CLAUDE=str(cli / "claude.cmd"))
        run("go", "test", "-timeout", "4m", "-count=1", "./pkg/localpath", "./pkg/localproc",
            "./pkg/hubupdate", "./pkg/nodeupdate", "./pkg/workspace", "./pkg/sessionproject",
            "./pkg/pairing", "./pkg/mobilelink", "./internal/pairlink")
        run("go", "test", "-timeout", "5m", "-count=1", "./cmd/lifeagent", "./internal/api",
            "./internal/node", "./internal/node/agyterminal", "./internal/work", "-run",
            "TestPhoneHandlerPrivileges|TestPhoneReasoningRequiresManagement|TestPhoneConnect|"
            "TestWorkspaceRegistrationIsLocal|TestWindowsOwners|TestWindowsPeer|TestWindowsChildListeners|"
            "TestDesktopSupervisor|TestT3|TestAgentEntryParity|TestHookFailsClosed")
        run("go", "test", "-timeout", "4m", "-count=1", "./pkg/toolcmd", "./pkg/desktop",
            "./pkg/agent", "./pkg/firststart", "./pkg/traediag", "-run",
            "TestWindowsPublicLauncher|TestWindowsTraeHints|TestWindowsArguments|TestLocalActions|"
            "TestVerifyNativeTools|TestWindowsProjectGrant|TestWindowsInstalledCLI|TestOfficialCLITurns")
        run(sys.executable, "-B", "-m", "unittest", "discover", "-s", "pkg/traediag")
        run(sys.executable, "scripts/windows/bundle.py")
        archive = Path("bin/moki-windows-x64.zip")
        run(sys.executable, "scripts/test-local-bundle.py", archive)
        with zipfile.ZipFile(archive) as bundle:
            exe = bundle.extract("moki-windows-x64/bin/lifeagent.exe", tmp)
        run(sys.executable, "scripts/test-node-update.py", exe)


if __name__ == "__main__":
    main()
