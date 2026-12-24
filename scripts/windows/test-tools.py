"""Stage two public CLI releases in an empty local test directory, without installing them."""
from hashlib import new
from pathlib import Path
import shutil
import sys
import urllib.request
import zipfile

# Pinned from the vendors' public Windows x64 release manifests.
# https://antigravity.google/cli/install.ps1
# https://trae.cn/trae-cli/install_v2.ps1
def fetch(path, url, algorithm, digest):
    with urllib.request.urlopen(url, timeout=90) as response, path.open("xb") as dest:
        shutil.copyfileobj(response, dest)
    h = new(algorithm)
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    if h.hexdigest() != digest:
        raise ValueError(f"Unexpected release digest for {path.name}")


root = Path(sys.argv[1])
root.mkdir()
fetch(root / "agy.exe",
      "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/cli_windows_x64.exe",
      "sha512", "23a63ac81eac53b55b62f41638b684a38c80a961a875999e71a14279e6e338582264a270c1fa09871006522839c3af8dd1e22a980f14e6e6728c90fced14bb2c")
bundle = root / "trae.zip"
fetch(bundle,
      "https://lf-cdn.trae.com.cn/obj/trae-com-cn/trae-cli/v2/releases/0.226.0/traex-windows-x86_64.zip",
      "sha256", "44a57ff5190765d209f2575976f99e04f6899bc77735d8f6dec778d3bb1ce9ee")
with zipfile.ZipFile(bundle) as z:
    z.extractall(root)
# Match the public installer's two generated files. No PATH changes, services,
# account setup, update tasks or changes outside this disposable directory.
(root / "traecli.cmd").write_bytes(b'@echo off\r\n"%~dp0traex.exe" %*\r\n')
(root / "trae-installation.json").write_bytes(b'{"channel":"public","release_channel":"stable","auto_update":false}')
