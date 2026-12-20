"""Audit reachable commits against the legacy ledger and named task contexts."""
import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TASKS = ROOT / "tasks"
ID = r"\bTASK-\d{3,}\b"


# Preserve unchanged historical rows. This is not retroactive certification.
BASE = "ce213386028cc67f8a7c4b62195580f1eb507104"


def delivery_errors(current, baseline, contexts):
    old = set(baseline.splitlines())
    errors = []
    for line in current.splitlines():
        if not line.startswith("| TASK-") or line in old:
            continue
        fields = [field.strip() for field in line.split("|")]
        if len(fields) < 5 or fields[3] != "completed":
            continue
        task = fields[1]
        if not re.fullmatch(ID, task):
            errors.append("任务编号格式错误")
            continue
        path = contexts / (task + ".md")
        if not path.exists():
            errors.append(task + " 缺少任务上下文")
            continue
        blocks = re.split(r"^## 正式验收[ \t]*$", path.read_text(), flags=re.M)
        if len(blocks) < 2:
            errors.append(task + " 缺少正式验收记录")
            continue
        section = re.split(r"^## ", blocks[-1], maxsplit=1, flags=re.M)[0]
        entries = [row[2:].split("|") for row in section.splitlines() if row.startswith("- ")]
        if not entries:
            errors.append(task + " 缺少逐项验收结果")
        for entry in entries:
            values = [v.strip() for v in entry]
            if len(values) != 6 or values[-1] != "通过" or any(
                v.lower() in {"", "-", "…", "todo", "tbd", "待验", "待验证", "未验证", "跳过"}
                for v in values
            ):
                errors.append(task + " 每项必须填写目标、版本、入口、结果、恢复验证并通过")
                break
    return errors


def audit(show, delivery_only=False):
    registered = re.findall(r"^\| (TASK-\d+) \|", (TASKS / "TASKLIST.md").read_text(), re.M)
    valid = {k for k in registered if (TASKS / "context" / (k + ".md")).is_file()}
    try:
        baseline = subprocess.check_output(["git", "show", BASE + ":tasks/TASKLIST.md"], cwd=ROOT, text=True)
    except subprocess.CalledProcessError:
        print("找不到验收基线，请在含 ce21338 的完整仓库运行检查")
        return 1
    errors = delivery_errors((TASKS / "TASKLIST.md").read_text(), baseline, TASKS / "context")
    if len(valid) != len(registered):
        errors.append("任务编号重复或缺失上下文")
    if delivery_only:
        print(f"检查 {len(valid)} 个任务，{len(errors)} 个问题")
        for error in errors:
            print(error)
        return int(bool(errors))
    ledger = {}
    for line in (TASKS / "HISTORY.md").read_text().splitlines():
        match = re.match(r"^\| `([0-9a-f]{12})` \|", line)
        if match:
            key = match[1]
            refs = set(re.findall(ID, line))
            if key in ledger or not refs or refs - valid:
                errors.append(key + " 历史索引重复或引用无效")
            ledger[key] = refs
    checkpoints = set(subprocess.check_output(
        ["git", "for-each-ref", "--format=%(objectname) %(refname)", "refs/t3/orchestration-v2/checkpoints/"],
        cwd=ROOT, text=True).splitlines())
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
            if not files.strip() and subject.startswith("t3 checkpoint ref=") and (
                sha + " " + subject.removeprefix("t3 checkpoint ref=") in checkpoints
            ):
                refs.add("TASK-103")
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
    parser.add_argument("--delivery-only", action="store_true", help="仅核对任务与正式验收记录")
    args = parser.parse_args()
    raise SystemExit(audit(args.list, args.delivery_only))
