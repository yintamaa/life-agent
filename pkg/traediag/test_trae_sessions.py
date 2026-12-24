"""Synthetic TRAE layouts from Persona's documented contracts. No home access."""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch

import trae_sessions as reader

HERE = Path(__file__).resolve().parent


class ReaderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base / "cli"
        shutil.copytree(HERE / "testdata", self.root)
        self.index = self.root / "session_index.jsonl"
        self.log = next(self.root.glob("sessions/*/*/*/rollout-*.jsonl"))
        self.state = self.root / "state_5.sqlite"
        self.history = self.root / "thread_history_1.sqlite"

    def cli(self, *args, error=None, root=None):
        p = subprocess.run([sys.executable, "-B", str(HERE / "trae_sessions.py"),
                            "--root", str(root or self.root), *args],
                           capture_output=True, text=True, timeout=8)
        self.assertEqual(p.returncode, 2 if error else 0, p.stderr)
        if error:
            self.assertFalse(p.stdout)
            result = json.loads(p.stderr)
            self.assertEqual(result["error"], error)
            self.assertTrue(result["recovery"])
            self.assertNotIn(str(self.base), p.stderr)
        else:
            self.assertFalse(p.stderr)
            return json.loads(p.stdout)

    def fingerprint(self):
        return {p: (p.stat().st_mtime_ns, p.read_bytes())
                for p in self.root.rglob("*") if p.is_file()}

    def test_list_show_dedup_no_write(self):
        before = self.fingerprint()
        self.assertEqual(self.cli("list")["sessions"], [{"id": "demo-1", "title": "Offline sample"}])
        self.assertEqual(self.cli("show", "demo-1")["messages"],
                         [{"role": "user", "text": "2 + 3?"}, {"role": "assistant", "text": "5"}])
        self.assertEqual(before, self.fingerprint())

    def test_index_optional_and_legacy(self):
        self.index.unlink()
        self.log.write_text('{"type":"session_meta","payload":{"id":"a"}}\n'
                            '{"type":"response_item","payload":{"type":"message","role":"user",'
                            '"content":[{"type":"input_text","text":"sample"}]}}\n')
        self.assertEqual(self.cli("list")["sessions"], [{"id": "a", "title": ""}])
        self.assertEqual(self.cli("show", "a")["messages"], [{"role": "user", "text": "sample"}])

    def test_conflicting_identity(self):
        with self.log.open("a") as f:
            f.write('{"type":"session_meta","payload":{"id":"other"}}\n')
        self.cli("show", "demo-1", error="ambiguous")

    def test_mixed_legacy_and_display(self):
        with self.log.open("a") as f:
            f.write('{"type":"response_item","payload":{"type":"message","role":"assistant","text":"5"}}\n'
                    '{"type":"response_item","payload":{"type":"message","role":"user","text":"new"}}\n')
        self.assertEqual([m["text"] for m in self.cli("show", "demo-1")["messages"]],
                         ["2 + 3?", "5", "new"])

    def test_turn_reuse_and_tools(self):
        with self.log.open("a") as f:
            f.write('{"type":"event_msg","payload":{"type":"task_started","turn_id":"t2"}}\n'
                    '{"type":"event_msg","payload":{"type":"item_completed","item":'
                    '{"type":"CommandExecution","text":"hidden"}}}\n'
                    '{"type":"event_msg","payload":{"type":"item_completed","item":'
                    '{"type":"AgentMessage","id":"a1","text":"six"}}}\n')
        self.assertEqual([m["text"] for m in self.cli("show", "demo-1")["messages"]],
                         ["2 + 3?", "5", "six"])

    def test_ignore_subagent_and_index_path(self):
        other = self.log.with_name("rollout-other.jsonl")
        other.write_text('{"type":"session_meta","payload":{"id":"other","source":'
                         '{"subagent":{"other":"guardian"}}}}\n')
        self.index.write_text('{"id":"other","thread_name":"ignored","path":"../outside"}\n')
        self.assertEqual(len(self.cli("list")["sessions"]), 1)
        self.cli("show", "other", error="not_found")

    def test_errors(self):
        self.cli("list", root=self.base / "absent", error="missing_data")
        self.cli("list", root=".", error="root_required")
        self.cli("list", root=str(self.root) + "/../cli", error="root_required")
        self.cli("show", "../outside", error="not_found")
        self.cli("show", "missing", error="not_found")
        self.log.write_text("not-json")
        self.cli("list", error="unsupported_format")
        with patch.object(reader.os, "listdir", side_effect=PermissionError):
            with self.assertRaisesRegex(reader.Problem, "read_failed"):
                reader.read_sessions(str(self.root))

    def test_links_fifo_and_unrelated_files(self):
        outside = self.base / "outside"
        outside.write_text("excluded")
        (self.root / "unrelated").symlink_to(outside)
        self.cli("list")
        alias = self.base / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        self.cli("list", root=alias, error="unsafe_path")
        self.log.unlink()
        self.log.symlink_to(outside)
        self.cli("show", "demo-1", error="unsafe_path")
        self.log.unlink()
        os.link(outside, self.log)
        self.cli("list", error="unsafe_path")
        self.log.unlink()
        if hasattr(os, "mkfifo"):
            os.mkfifo(self.log)
            self.cli("list", error="unsafe_path")
        self.log.parent.rename(self.base / "day")
        self.log.parent.symlink_to(self.base / "day", target_is_directory=True)
        self.cli("list", error="unsafe_path")

    @unittest.skipUnless(os.name == "nt", "Windows paths")
    def test_windows_paths(self):
        for invalid in ("C:", "C:relative", "C:/", r"\\server\share", r"\\?\C:\temp"):
            self.cli("list", root=invalid, error="root_required")
        for invalid in ("name:stream", "nul.txt", "bad."):
            self.cli("list", root=self.root / invalid, error="unsafe_path")
        self.cli("list", root=self.root.as_posix())
        with reader.descend(None, [self.root.anchor, *self.root.parts[1:]]) as directory:
            with self.assertRaises(PermissionError):
                self.root.rename(self.base / "moved")
            with reader.opened(directory, self.index.name):
                with self.assertRaises(PermissionError):
                    self.index.write_text("do not write")

    def test_duplicate_and_line_limit(self):
        with patch.object(reader, "LINE", 8):
            with self.assertRaisesRegex(reader.Problem, "too_large"):
                reader.read_sessions(str(self.root))
        shutil.copyfile(self.log, self.log.with_name("rollout-copy.jsonl"))
        self.cli("show", "demo-1", error="ambiguous")

    def test_incomplete_db_never_falls_back(self):
        self.state.touch()
        self.cli("list", error="unsupported_sqlite")
        self.history.touch()
        self.cli("show", "demo-1", error="unsupported_sqlite")
        (self.root / "state_5.sqlite-wal").touch()
        self.cli("list", error="unstable_sqlite")
        (self.root / "state_10.sqlite").touch()
        self.cli("list", error="ambiguous")

    def databases(self):
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""
                CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,source TEXT,archived INTEGER,
                                     updated_at INTEGER,history_mode TEXT);
                INSERT INTO threads VALUES ('demo-1','Paged','cli',0,3,'paginated'),
                    ('old','Archived','cli',1,1,'paginated'),
                    ('review','Review','{"subagent":{"other":"guardian"}}',0,4,'paginated');
            """)
        with closing(sqlite3.connect(self.history)) as db:
            db.executescript("""
                CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, rollout_ordinal INTEGER);
                INSERT INTO thread_turns VALUES ('demo-1','t',1), ('demo-1','next',2), ('review','t',1);
                CREATE TABLE thread_items(thread_id TEXT, turn_id TEXT, item_id TEXT,
                    rollout_ordinal INTEGER, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
                INSERT INTO thread_items VALUES
                  ('demo-1','t','a',2,2,'{"type":"agentMessage","text":"B"}','agentMessage'),
                  ('demo-1','t','z',1,1,'{"type":"userMessage","content":[{"type":"text","text":"A"}]}','userMessage'),
                  ('demo-1','next','c',0,3,'{"type":"agentMessage","text":"C"}','agentMessage'),
                  ('review','t','b',0,1,'{"type":"agentMessage","text":"hidden"}','agentMessage');
            """)

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_sqlite_precedence_order_and_no_write(self):
        self.databases()
        before = self.fingerprint()
        self.assertEqual(self.cli("list"), {"source": "sqlite", "sessions": [
            {"id": "demo-1", "title": "Paged"}]})
        self.assertEqual(self.cli("show", "demo-1")["messages"], [
            {"role": "user", "text": "A"}, {"role": "assistant", "text": "B"},
            {"role": "assistant", "text": "C"}])
        self.cli("show", "review", error="not_found")
        self.cli("show", "old", error="not_found")
        self.assertEqual(before, self.fingerprint())
        self.history.unlink()
        self.history.symlink_to(self.state)
        self.cli("show", "demo-1", error="unsafe_path")

    def assert_history_rejected(self, error):
        # A readable JSONL rollout exists for this same ID throughout.
        self.assertTrue(self.log.is_file())
        before = self.fingerprint()
        self.cli("list", error=error)  # exit 2, recovery, no stdout or fallback
        self.cli("show", "demo-1", error=error)
        self.assertEqual(before, self.fingerprint())

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_list_history_truncated_pages(self):
        self.databases()
        data = self.history.read_bytes()
        size = int.from_bytes(data[16:18], "big")
        if size == 1:
            size = 65536
        self.assertEqual(data[24:28], data[92:96])
        self.assertEqual(int.from_bytes(data[28:32], "big") * size, len(data))
        for missing in (1, size // 2, size):
            with self.subTest(missing=missing):
                self.history.write_bytes(data[:-missing])
                self.assert_history_rejected("unsupported_sqlite")

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_sqlite_page_sizes(self):
        self.databases()
        for power in range(9, 17):
            size = 1 << power
            with self.subTest(size=size):
                with closing(sqlite3.connect(self.history)) as db:
                    db.execute(f"PRAGMA page_size={size}")
                    db.execute("VACUUM")
                encoded = int.from_bytes(self.history.read_bytes()[16:18], "big")
                self.assertEqual(encoded, 1 if size == 65536 else size)
                self.assertEqual(self.cli("list")["source"], "sqlite")
                self.assertEqual(self.cli("show", "demo-1")["source"], "sqlite")

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_sqlite_invalid_header_before_deserialize(self):
        self.databases()
        data = self.state.read_bytes()
        for offset, value in [(16, b"\x00\x00"), (16, b"\x01\x00"), (16, b"\x06\x00"),
                              (28, (1).to_bytes(4, "big"))]:
            with self.subTest(offset=offset, value=value):
                self.state.write_bytes(data[:offset] + value + data[offset + len(value):])
                with patch.object(reader.sqlite3, "connect") as connect:
                    with self.assertRaisesRegex(reader.Problem, "unsupported_sqlite"):
                        reader.read_sessions(str(self.root))
                    connect.assert_not_called()

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_sqlite_unknown_or_stale_page_count(self):
        self.databases()
        original = self.history.read_bytes()
        for count in (0, 999):
            with self.subTest(count=count):
                data = bytearray(original)
                data[28:32] = count.to_bytes(4, "big")
                if count:
                    data[92] ^= 1  # version-valid-for differs from change counter
                self.history.write_bytes(data)
                self.assertEqual(self.cli("list")["source"], "sqlite")
                self.assertEqual(self.cli("show", "demo-1")["source"], "sqlite")

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_list_history_wal_header_without_sidecars(self):
        self.databases()
        with closing(sqlite3.connect(self.history)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",))
        self.assertEqual(self.history.read_bytes()[18:20], bytes([2, 2]))
        self.assertFalse(list(self.root.glob("*.sqlite-*")))
        self.assert_history_rejected("unstable_sqlite")

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_list_history_corrupt(self):
        self.databases()
        data = self.history.read_bytes()
        for broken in (b"not a database", data[:100]):
            with self.subTest(size=len(broken)):
                self.history.write_bytes(broken)
                self.assert_history_rejected("unsupported_sqlite")

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_list_history_schema(self):
        self.databases()
        data = self.history.read_bytes()
        for sql in ("DROP TABLE thread_items", "DROP TABLE thread_turns",
                    "ALTER TABLE thread_items DROP COLUMN item_json"):
            with self.subTest(sql=sql):
                self.history.write_bytes(data)
                with closing(sqlite3.connect(self.history)) as db:
                    db.execute(sql)
                self.assert_history_rejected("unsupported_sqlite")

    @unittest.skipUnless(hasattr(sqlite3.Connection, "deserialize"), "needs Python 3.11+")
    def test_list_does_not_decode_messages(self):
        self.databases()
        with closing(sqlite3.connect(self.history)) as db, db:
            db.execute("UPDATE thread_items SET item_json='invalid'")
        self.assertEqual(self.cli("list")["source"], "sqlite")
        self.cli("show", "demo-1", error="unsupported_format")

    def test_sqlite_schema_error(self):
        with closing(sqlite3.connect(self.state)) as db:
            db.execute("CREATE VIEW threads AS SELECT 1")
        self.history.touch()
        self.cli("list", error="unsupported_sqlite")


if __name__ == "__main__":
    unittest.main()
