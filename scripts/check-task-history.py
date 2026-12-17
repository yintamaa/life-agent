"""Audit reachable commits against the legacy ledger and named task contexts."""
import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TASKS = ROOT / "tasks"
ID = r"\bTASK-\d{3,}\b"


def audit(show):
    registered = re.findall(r"^\| (TASK-\d+) \|", (TASKS / "TASKLIST.md").read_text(), re.M)
    valid = {k for k in registered if (TASKS / "context" / (k + ".md")).is_file()}
    errors = []
    if len(valid) != len(registered):
        errors.append("任务编号重复或缺失上下文")
    ledger = {}
    for line in (TASKS / "HISTORY.md").read_text().splitlines():
        match = re.match(r"^\| `([0-9a-f]{12})` \|", line)
        if match:
            key = match[1]
            refs = set(re.findall(ID, line))
            if key in ledger or not refs or refs - valid:
                errors.append(key + " 历史索引重复或引用无效")
            ledger[key] = refs
    raw = subprocess.check_output(
        ["git", "log", "--all", "--format=%x00%H%x01%s%x01", "--name-only"],
        cwd=ROOT, text=True, errors="replace")
    entries = raw.split("\0")[1:]
    for entry in entries:
        sha, subject, files = entry.split("\x01", 2)
        refs = ledger.get(sha[:12])
        if refs is None:
            refs = set(re.findall(ID, subject))
            refs.update(re.findall(r"^tasks/context/(TASK-\d+)\.md$", files, re.M))
            if not files.strip() and subject.startswith("persona checkpoint:"):
                refs.add("TASK-082")
        if not refs or refs - valid:
            errors.append(sha[:12] + " 缺少有效任务 " + ", ".join(sorted(refs - valid)))
        elif show:
            print(sha[:12], *sorted(refs))
    print(f"检查 {len(entries)} 个提交，{len(valid)} 个任务，{len(errors)} 个问题")
    for error in errors:
        print(error)
    return int(bool(errors))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list", action="store_true", help="列出全部提交及任务")
    raise SystemExit(audit(parser.parse_args().list))
