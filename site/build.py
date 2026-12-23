"""Build the allowlisted public files only. Run with python3 site/build.py OUTPUT [RELEASES_JSON]."""
import html
import json
import os
from pathlib import Path
import shutil
import sys
from urllib.request import Request, urlopen

from downloads import catalogue

ROOT = Path(__file__).resolve().parents[1]
REPO = "yintamaa/moki-xiaoci"
RELEASE_SOURCES = {REPO, "yintamaa/life-agent"}


def fetch(url, limit):
    with urlopen(Request(url, headers={"User-Agent": "life-agent-downloads"}), timeout=40) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("asset too large")
        return data


def build(out, releases_file=None, repository=REPO):
    if repository not in RELEASE_SOURCES:
        raise ValueError("unexpected release repository")
    limit = 4 << 20
    if releases_file is None:
        data = fetch(f"https://api.github.com/repos/{repository}/releases?per_page=100", limit)
    else:
        with releases_file.open("rb") as source:
            data = source.read(limit + 1)
        if len(data) > limit:
            raise ValueError("release list too large")
    rows = json.loads(data)
    cert = (ROOT / "android/release-cert.sha256").read_text().strip()
    releases = catalogue(rows, repository, cert, fetch)
    latest = releases[0]
    history = "".join(
        f'<li><a href="{r.url}">Android {r.version} ↓</a><time>{r.date}</time>'
        f'<a href="{r.url}.sha256">SHA-256</a></li>' for r in releases[1:])
    page = (ROOT / "site/index.html").read_text()
    for name, value in dict(repository=repository, version=latest.version, date=latest.date, url=latest.url,
                            size=f"{latest.size / 1_000_000:.2f}", sha=latest.sha256, cert=cert).items():
        page = page.replace("{{"+name+"}}", html.escape(value))
    page = page.replace("{{history}}", history)
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text(page)
    shutil.copyfile(ROOT / "docs/assets/android-download-qr.png", out / "phone.png")
    shutil.copyfile(ROOT / "site/xiaoci.svg", out / "xiaoci.svg")


if __name__ == "__main__":
    build(*map(Path, sys.argv[1:]), repository=os.environ.get("GITHUB_REPOSITORY", REPO))
