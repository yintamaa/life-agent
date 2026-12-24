"""Opt-in, offline TRAE history reader. Public API: read_sessions(root, session_id=None)."""

import argparse
import datetime
import errno
import json
import os
import re
import sqlite3
import stat
import sys
from collections import Counter
from contextlib import contextmanager, closing

LIMIT = 128 << 20
LINE = 8 << 20
RECOVERY = {
    "root_required": "请用 --root 指定已授权的 TRAE CLI 数据绝对目录，禁止根目录和相对跳转。",
    "unsafe_path": "只接受真实目录与单链接常规文件。检查软链接、硬链接或特殊文件。",
    "missing_data": "未找到目录或会话。请确认所选目录包含 sessions 日期目录或完整的离线数据库对。",
    "read_failed": "无法读取或文件正在变化。请核对原有读取权限，使用稳定的离线副本重试。",
    "unsupported_format": "格式损坏或不支持。请核对 CLI 版本、首行 session_meta 和消息结构。",
    "unsupported_sqlite": "请重新获取同一时点的完整非 WAL 离线数据库对，不要补页或改写库头。核对 Python 3.11+ 的 SQLite deserialize 支持和表结构。",
    "unstable_sqlite": "检测到日志或 WAL 模式。请选用一致的非 WAL 离线快照，不要删除日志。",
    "ambiguous": "检测到重复会话或多版数据库。请选择只含一套一致数据的目录。",
    "not_found": "未找到该主会话。请重新 list，使用返回的完整 ID。",
    "too_large": "超过离线读取限制。请选择更小的离线样本。",
}


class Problem(Exception):
    pass


@contextmanager
def posix_open(parent, name, directory):
    # Every component is a single name. Pin the parent and reject link traversal
    # at open time, even if another process replaces a directory entry.
    if name != "/" and ("/" in name or name in ("", ".", "..")):
        raise Problem("unsafe_path")
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    if directory:
        flags |= os.O_DIRECTORY
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if not safe(info, directory):
        raise Problem("unsafe_path")
    fd = os.open(name, flags, dir_fd=parent)
    try:
        actual = os.fstat(fd)
        if not safe(actual, directory) or not os.path.samestat(info, actual):
            raise Problem("unsafe_path")
        yield fd
    finally:
        os.close(fd)


if os.name == "nt":
    # The packaged CLI embeds the module ahead of this script in isolated
    # mode. The standalone reader loads the same implementation locally.
    if "windows_open" not in globals():
        from windows_files import windows_open
    open_component = windows_open
else:
    open_component = posix_open


@contextmanager
def opened(parent, name, directory=False):
    with open_component(parent, name, directory) as fd:
        if directory:
            yield fd
            return
        actual = os.fstat(fd)
        if not safe(actual, False):
            raise Problem("unsafe_path")
        if actual.st_size > LIMIT:
            raise Problem("too_large")
        yield fd
        end = os.fstat(fd)
        if not safe(end, False) or (end.st_size, end.st_mtime_ns) != (actual.st_size, actual.st_mtime_ns):
            raise Problem("read_failed")


def safe(info, directory):
    if directory:
        return stat.S_ISDIR(info.st_mode)
    return stat.S_ISREG(info.st_mode) and info.st_nlink == 1


@contextmanager
def descend(parent, parts):
    if not parts:
        yield parent
        return
    with opened(parent, parts[0], True) as child:
        with descend(child, parts[1:]) as last:
            yield last


def lines(parent, name):
    with opened(parent, name) as fd, os.fdopen(fd, "rb", closefd=False) as f:
        while True:
            line = f.readline(LINE + 1)
            if not line:
                break
            if len(line) > LINE or f.tell() > LIMIT:
                raise Problem("too_large")
            if line.strip():
                yield obj(json.loads(line))


def obj(value):
    if not isinstance(value, dict):
        raise Problem("unsupported_format")
    return value


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", value)


def main_thread(meta):
    source = meta.get("source", "")
    return (meta.get("thread_source") != "subagent"
            and "subagent" not in str(source).lower()
            and "guardian" not in str(source).lower())


def rollouts(parent, date=()):
    for name in sorted(os.listdir(parent)):
        if len(date) == 3:
            if re.fullmatch(r"rollout-[^/]+\.jsonl", name):
                yield parent, name
        elif re.fullmatch(r"[0-9]{4}" if not date else r"[0-9]{2}", name):
            parts = date + (name,)
            if len(parts) == 3:
                try:
                    datetime.date(*map(int, parts))
                except ValueError:
                    continue
            with opened(parent, name, True) as child:
                yield from rollouts(child, parts)


def message(item):
    kind = obj(item).get("type", "")
    if kind in ("UserMessage", "userMessage"):
        role = "user"
    elif kind in ("AgentMessage", "agentMessage"):
        role = "assistant"
    elif kind == "message" and item.get("role") in ("user", "assistant"):
        role = item["role"]
    else:
        return None
    text = item.get("text")
    if text is None:
        text = "\n".join(c["text"] for c in item.get("content", [])
                         if obj(c).get("type") in ("text", "Text", "input_text", "output_text"))
    if not isinstance(text, str):
        raise Problem("unsupported_format")
    if not text.strip() or (role == "user" and text.lstrip().startswith((
            "<environment_context", "<user_instructions", "# AGENTS.md", "<system-reminder",
            "<turn_aborted", "<user_shell_command", "<command-", "<local-command",
            "<task-notification", "<bash-", "<user-memory-input", "[Request interrupted"))):
        return None
    return {"role": role, "text": text}


def transcript(records):
    entries, seen = [], set()
    modern = Counter()
    generation = 0
    turn = ""
    for record in records:
        kind = record["type"]
        if kind == "session_meta":
            raise Problem("ambiguous")
        if kind not in ("event_msg", "history_mutation", "response_item"):
            continue
        payload = obj(record["payload"])
        if kind == "response_item":
            entry = message(payload)
            if entry:
                entries.append((entry, (generation, entry["role"], entry["text"])))
            continue
        if kind == "history_mutation":
            items = payload.get("display_completions", [])
        elif payload.get("type") == "task_started":
            turn = payload.get("turn_id", "")
            generation += 1
            seen.clear()
            continue
        elif payload.get("type") == "item_completed":
            items = [payload]
        else:
            continue
        for completion in items:
            item = obj(obj(completion)["item"])
            entry = message(item)
            if entry:
                turn = completion.get("turn_id") or payload.get("turn_id") or turn
                key = (turn, item.get("id"))
                if key[1] and key in seen:
                    continue
                seen.add(key)
                modern[generation, entry["role"], entry["text"]] += 1
                entries.append((entry, None))
    # Mirror copies may precede the display event. Match one for one and
    # retain legacy-only messages in their original order.
    result = []
    for entry, legacy_key in entries:
        if legacy_key and modern[legacy_key]:
            modern[legacy_key] -= 1
        else:
            result.append(entry)
    return result


def json_history(root, names, target):
    titles, rows, messages = {}, {}, []
    if target is None and "session_index.jsonl" in names:
        for row in lines(root, "session_index.jsonl"):
            if not valid_id(row.get("id")) or not isinstance(row.get("thread_name"), str):
                raise Problem("unsupported_format")
            titles[row["id"]] = row["thread_name"]
    if "sessions" not in names:
        raise Problem("missing_data")
    with opened(root, "sessions", True) as sessions, closing(rollouts(sessions)) as files:
        for parent, name in files:
            with closing(lines(parent, name)) as records:
                first = next(records, {})
                meta = obj(first.get("payload"))
                sid = meta.get("id")
                if first.get("type") != "session_meta" or not valid_id(sid):
                    raise Problem("unsupported_format")
                if not main_thread(meta) or (target is not None and sid != target):
                    continue
                if sid in rows:
                    raise Problem("ambiguous")
                rows[sid] = titles.get(sid, "")
                if target is not None:
                    messages = transcript(records)
    return rows, messages


def database_name(names, prefix):
    matches = [n for n in names if re.fullmatch(prefix + r"_[0-9]+\.sqlite", n)]
    if len(matches) > 1:
        raise Problem("ambiguous")
    return matches[0] if matches else None


@contextmanager
def snapshot(root, name, table):
    # Never pass a filesystem path to SQLite, even in read-only mode:
    # journal/SHM access and path re-resolution would escape our file policy.
    if not hasattr(sqlite3.Connection, "deserialize"):
        raise Problem("unsupported_sqlite")
    with opened(root, name) as fd, os.fdopen(fd, "rb", closefd=False) as f:
        data = f.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise Problem("too_large")
    if len(data) < 100 or not data.startswith(b"SQLite format 3\0"):
        raise Problem("unsupported_sqlite")
    if data[18:20] != b"\x01\x01":
        raise Problem("unstable_sqlite")
    page_size = int.from_bytes(data[16:18], "big")
    if page_size == 1:
        page_size = 65536
    if not 512 <= page_size <= 65536 or page_size & (page_size - 1):
        raise Problem("unsupported_sqlite")
    pages, remainder = divmod(len(data), page_size)
    if remainder:
        raise Problem("unsupported_sqlite")
    # SQLite file format §1.3.7: a zero or stale count defers to file size.
    declared = int.from_bytes(data[28:32], "big")
    if declared and data[24:28] == data[92:96] and declared != pages:
        raise Problem("unsupported_sqlite")
    with closing(sqlite3.connect(":memory:")) as db:
        db.deserialize(data)
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA query_only=ON")
        if not db.execute("SELECT 1 FROM pragma_table_list WHERE schema='main' "
                          "AND name=? AND type='table'", (table,)).fetchone():
            raise Problem("unsupported_sqlite")
        if table == "thread_items" and not db.execute(
                "SELECT 1 FROM pragma_table_list WHERE schema='main' "
                "AND name='thread_turns' AND type='table'").fetchone():
            raise Problem("unsupported_sqlite")
        yield db


def sql_history(root, names, state, history, target):
    if not state or not history:
        raise Problem("unsupported_sqlite")
    if any(n + suffix in names for n in (state, history)
           for suffix in ("-wal", "-shm", "-journal")):
        raise Problem("unstable_sqlite")
    rows, messages = {}, []
    with snapshot(root, state, "threads") as db:
        sql = "SELECT id, title, source FROM threads WHERE archived=0"
        params = ()
        if target is not None:
            sql += " AND id=?"
            params = (target,)
        for sid, title, source in db.execute(sql + " ORDER BY updated_at DESC, id", params):
            if not valid_id(sid) or not isinstance(title, str) or not isinstance(source, str):
                raise Problem("unsupported_sqlite")
            if main_thread({"source": source}):
                if sid in rows:
                    raise Problem("ambiguous")
                rows[sid] = title
    with snapshot(root, history, "thread_items") as db:
        sql = """SELECT i.item_json FROM thread_turns t
                 JOIN thread_items i ON i.thread_id=t.thread_id AND i.turn_id=t.turn_id
                 WHERE t.thread_id=? AND i.thread_id=?
                 ORDER BY t.rollout_ordinal, i.rollout_ordinal, i.item_id"""
        if target is None:
            # Resolve the same columns as show without fetching message rows.
            db.execute(sql + " LIMIT 0", (None, None))
        elif target in rows:
            for raw, in db.execute(sql, (target, target)):
                entry = message(json.loads(raw))
                if entry:
                    messages.append(entry)
    return rows, messages


def read_sessions(root, session_id=None):
    """Return local JSON-compatible data. Never use untrusted paths from clients."""
    anchor = "/"
    if os.name == "nt":
        root = root.replace("\\", "/")
        if not re.match(r"^[A-Za-z]:/", root):
            raise Problem("root_required")
        anchor, root = root[:2] + os.sep, root[2:]
    parts = [p for p in root.split("/") if p]
    if not root.startswith("/") or not parts or len(parts) > 128 or any(
            p in (".", "..") or "\0" in p for p in parts):
        raise Problem("root_required")
    if session_id is not None and not valid_id(session_id):
        raise Problem("not_found")
    try:
        with descend(None, [anchor] + parts) as directory:
            names = set(os.listdir(directory))
            state = database_name(names, "state")
            history = database_name(names, "thread_history")
            if state or history:
                source = "sqlite"
                rows, messages = sql_history(directory, names, state, history, session_id)
            else:
                source = "jsonl"
                rows, messages = json_history(directory, names, session_id)
    except FileNotFoundError:
        raise Problem("missing_data") from None
    except OSError as exc:
        raise Problem("unsafe_path" if exc.errno == errno.ELOOP else "read_failed") from None
    except sqlite3.Error:
        raise Problem("unsupported_sqlite") from None
    except (ValueError, TypeError, KeyError, RecursionError, OverflowError):
        raise Problem("unsupported_format") from None
    if session_id is None:
        if not rows:
            raise Problem("missing_data")
        return {"source": source, "sessions": [{"id": k, "title": v} for k, v in rows.items()]}
    if session_id not in rows:
        raise Problem("not_found")
    if not messages:
        raise Problem("unsupported_format")
    return {"source": source, "id": session_id, "messages": messages}


def main():
    parser = argparse.ArgumentParser(prog="lifeagent trae", description="只读检查选定的 TRAE CLI 离线数据")
    parser.add_argument("--root", required=True, help="已授权数据目录的绝对路径")
    commands = parser.add_subparsers(required=True)
    commands.add_parser("list")
    commands.add_parser("show").add_argument("session_id")
    args = parser.parse_args()
    try:
        result = read_sessions(args.root, getattr(args, "session_id", None))
    except Problem as exc:
        print(json.dumps({"error": str(exc), "recovery": RECOVERY[str(exc)]},
                         ensure_ascii=False), file=sys.stderr)
        return 2
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
