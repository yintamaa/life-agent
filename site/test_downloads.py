from hashlib import sha256
import json
from pathlib import Path
import unittest
from downloads import catalogue


class DownloadTest(unittest.TestCase):
    def setUp(self):
        self.rows, self.files = [], {}
        for version, code in [("0.9.0", 1), ("0.10.0", 2)]:
            tag = "android-v" + version
            base = "https://github.com/example/demo/releases/download/" + tag + "/"
            digest = sha256(b"apk").hexdigest()
            files = {"life-agent.apk": b"apk", "life-agent.apk.sha256": (digest+"  life-agent.apk").encode(),
                     "android.json": json.dumps(dict(name="life-agent.apk", version=version,
                        certificate_sha256="cert", version_code=code, sha256=digest)).encode()}
            self.files.update({base+k: v for k, v in files.items()})
            self.rows.append(dict(tag_name=tag, draft=False, prerelease=False,
                published_at="2026-12-20T00:00:00Z", assets=[
                dict(name=k, size=len(v), browser_download_url=base+k) for k, v in files.items()]))

    def run_catalogue(self, cert="cert"):
        return catalogue(self.rows, "example/demo", cert, lambda url, limit: self.files[url])

    def test_stable_semver(self):
        self.rows.extend([dict(self.rows[0], tag_name="v5.1.0"),
                          dict(self.rows[0], tag_name="android-v3.0.0", prerelease=True)])
        self.assertEqual([r.version for r in self.run_catalogue()], ["0.10.0", "0.9.0"])

    def test_foreign_asset(self):
        self.rows[1]["assets"][0]["browser_download_url"] = "https://example.org/other.apk"
        self.assertRaises(ValueError, self.run_catalogue)

    def test_damaged_binary(self):
        self.files[self.rows[1]["assets"][0]["browser_download_url"]] = b"bad"
        self.assertRaises(ValueError, self.run_catalogue)

    def test_certificate_mismatch(self):
        self.assertRaises(ValueError, self.run_catalogue, "different")

    def test_empty(self):
        self.rows.clear()
        self.assertRaises(ValueError, self.run_catalogue)

    def test_update_guidance_before_and_after_pairing(self):
        page = Path(__file__).with_name("index.html").read_text(encoding="utf-8")
        guidance = page.split('<details id="update">', 1)[1].split("</details>", 1)[0]
        for step in ("未配对", "欢迎页", "手机设置", "检查更新", "下载并安装", "旧版", "签名", "Xcode"):
            self.assertIn(step, guidance)

    def test_ci_release_list_skips_api_and_keeps_validation(self):
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from build import build

        with TemporaryDirectory() as root, patch("build.fetch") as fetch:
            source = Path(root) / "releases.json"
            out = Path(root) / "public"
            source.write_text("[]")
            with self.assertRaisesRegex(ValueError, "no stable Android release"):
                build(out, source)
            source.write_bytes(b" " * ((4 << 20) + 1))
            with self.assertRaisesRegex(ValueError, "release list too large"):
                build(out, source)
            fetch.assert_not_called()
            self.assertFalse(out.exists())

    def test_migration_keeps_links_and_verified_assets_on_the_same_repository(self):
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from build import build, ROOT

        certificate = (ROOT / "android/release-cert.sha256").read_text().strip()
        with TemporaryDirectory() as root, patch("build.fetch") as fetch:
            source = Path(root) / "releases.json"
            out = Path(root) / "public"
            for repo in ("yintamaa/life-agent", "yintamaa/moki-xiaoci"):
                source.write_text(json.dumps(self.rows).replace("example/demo", repo))
                files = {k.replace("example/demo", repo): v.replace(b'"cert"', json.dumps(certificate).encode())
                         for k, v in self.files.items()}
                fetch.side_effect = lambda url, limit: files[url]
                build(out, source, repository=repo)
                page = (out / "index.html").read_text()
                self.assertIn(f"https://github.com/{repo}/releases/download/android-v0.10.0/life-agent.apk", page)
                self.assertIn(f"https://github.com/{repo}/blob/main/docs/ios.md", page)
                self.assertIn(f"git clone https://github.com/{repo}.git\ncd {repo.split('/')[-1]}\nmake start", page)
                self.assertNotIn("{{", page)
            fetch.reset_mock()
            for repo in ("yintamaa/life-agent", "other/moki-xiaoci"):
                with self.assertRaises(ValueError):
                    build(out, source, repository=repo)
                self.assertEqual((out / "index.html").read_text(), page)
            fetch.assert_not_called()
