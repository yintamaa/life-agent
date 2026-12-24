"""Check the public visitor paths from the generated Pages directory."""
from html.parser import HTMLParser
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

import build
from downloads import Release


class Page(HTMLParser):
    def __init__(self, markup):
        super().__init__()
        self.ids = []
        self.links = []
        self.images = []
        self.resources = []
        self.feed(markup)

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if "id" in values:
            self.ids.append(values["id"])
        if tag == "a":
            self.links.append(values["href"])
        if tag == "img":
            self.images.append(values)
        if tag in {"img", "script"}:
            self.resources.append(values["src"])
        if tag == "link" and values["rel"] in {"icon", "stylesheet"}:
            self.resources.append(values["href"])


class HomeTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.out = root / "public"
        releases = root / "releases.json"
        releases.write_text(json.dumps([]))

        def release(version, code):
            url = f"https://github.com/{build.REPO}/releases/download/android-v{version}/life-agent.apk"
            return Release(version, "2026-12-20", url, 2340000, "a" * 64, code)

        self.current = release("1.2.0", 2)
        self.previous = release("1.1.0", 1)
        with patch("build.catalogue", return_value=[self.current, self.previous]):
            build.build(self.out, releases)
        self.html = (self.out / "index.html").read_text()
        self.page = Page(self.html)

    def test_public_files_and_fallbacks(self):
        expected = {
            "index.html", "phone.png", "xiaoci.svg", "home.css", "home.js", "valley.png",
            "desktop.webp", "preview.png", "moki-tour.mp4", "tour/message.webp",
            "tour/dispatch.webp", "tour/approve.webp", "tour/result.webp", "tour/follow.webp",
        }
        actual = {p.relative_to(self.out).as_posix() for p in self.out.rglob("*") if p.is_file()}
        self.assertEqual(actual, expected)
        for name in self.page.resources:
            self.assertIn(name, actual)
        for image in self.page.images:
            self.assertIn("alt", image)
        for name in self.page.links:
            if name != "./" and not name.startswith("#") and not urlsplit(name).scheme:
                self.assertIn(name, actual)
        # All frames and the MP4 remain directly reachable without JavaScript.
        for name in expected:
            if name.endswith((".webp", ".mp4")):
                self.assertIn(name, self.page.links)
        self.assertIn("preview.png", self.html)
        self.assertIn("valley.png", (self.out / "home.css").read_text())

    def test_bookmarks_downloads_and_qr(self):
        self.assertEqual(len(self.page.ids), len(set(self.page.ids)))
        for name in {"demo", "start", "download", "update", "verify", "versions"}:
            self.assertIn(name, self.page.ids)
        for link in self.page.links:
            if link.startswith("#"):
                self.assertIn(link[1:], self.page.ids)
        self.assertGreaterEqual(self.page.links.count(self.current.url), 2)
        for release in (self.current, self.previous):
            self.assertIn(release.url, self.page.links)
            self.assertIn(release.url + ".sha256", self.page.links)
        self.assertIn(self.current.sha256, self.html)
        self.assertIn((build.ROOT / "android/release-cert.sha256").read_text().strip(), self.html)
        self.assertEqual((self.out / "phone.png").read_bytes(),
                         (build.ROOT / "docs/assets/android-download-qr.png").read_bytes())

    def test_start_command_matches_both_readmes(self):
        command = f"git clone https://github.com/{build.REPO}.git\ncd {build.REPO.split('/')[-1]}\nmake start"
        self.assertIn(command, self.html)
        for name in ("README.md", "README.en.md"):
            readme = (build.ROOT / name).read_text()
            self.assertIn(command, readme)
            self.assertIn("docs/assets/moki-tour.gif", readme)
            self.assertIn("site/preview.png", readme)
            self.assertIn("moki-tour.mp4", readme)
            self.assertIn("/#demo", readme)
        self.assertTrue((build.ROOT / "docs/assets/moki-tour.gif").read_bytes().startswith(b"GIF89a"))
