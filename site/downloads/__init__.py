"""Verified Android release catalogue. No network or repository state here."""
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
import re


@dataclass(frozen=True)
class Release:
    version: str
    date: str
    url: str
    size: int
    sha256: str
    code: int


def catalogue(releases, repository, certificate, fetch, limit=10):
    """fetch(url, byte_limit) returns bytes. Fail before replacing a good site."""
    stable = {}
    for row in releases:
        tag = row["tag_name"]
        if row["draft"] or row["prerelease"] or not re.fullmatch(r"android-v[0-9]+\.[0-9]+\.[0-9]+", tag):
            continue
        version = tag.removeprefix("android-v")
        stable[tuple(map(int, version.split(".")))] = row
    if not stable:
        raise ValueError("no stable Android release")
    result = []
    for key in sorted(stable, reverse=True)[:limit]:
        row = stable[key]
        tag = row["tag_name"]
        version = tag.removeprefix("android-v")
        base = f"https://github.com/{repository}/releases/download/{tag}/"
        assets = {a["name"]: a for a in row["assets"]}
        apk = "life-agent.apk"
        for name in (apk, apk + ".sha256", "android.json"):
            if name not in assets or assets[name]["browser_download_url"] != base + name:
                raise ValueError(f"missing or unexpected asset for {tag}")
        manifest = json.loads(fetch(base + "android.json", 65536))
        checksum = fetch(base + apk + ".sha256", 1024).decode().split()
        size = assets[apk]["size"]
        digest = manifest["sha256"]
        if (manifest["name"] != apk or manifest["version"] != version
                or manifest["certificate_sha256"] != certificate
                or not re.fullmatch("[0-9a-f]{64}", digest)
                or checksum != [digest, apk] or not 0 < size <= 128 << 20
                or type(manifest["version_code"]) is not int or manifest["version_code"] < 1
                or (result and result[-1].code <= manifest["version_code"])):
            raise ValueError(f"invalid Android metadata for {tag}")
        if not result:
            binary = fetch(base + apk, size)
            if len(binary) != size or hashlib.sha256(binary).hexdigest() != digest:
                raise ValueError("APK checksum mismatch")
        date = datetime.fromisoformat(row["published_at"].replace("Z", "+00:00")).date()
        result.append(Release(version, str(date), base + apk, size, digest, manifest["version_code"]))
    return result
