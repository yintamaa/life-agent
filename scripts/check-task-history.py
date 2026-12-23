"""Audit reachable commits against the legacy ledger and named task contexts."""
import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TASKS = ROOT / "tasks"
ID = r"\bTASK-\d{3,}\b"


# The exact TASKLIST.md blob is shared by the two histories (ce21338 and
# a5ddcb0). Preserve unchanged rows without certifying them retroactively.
BASE_LIST = "234b2aa902830e8ae51f094bb524a78550c0943f"


def acceptance_entries(path):
    blocks = re.split(r"^## 正式验收[ \t]*$", path.read_text(), flags=re.M)
    if len(blocks) < 2:
        return []
    section = re.split(r"^## ", blocks[-1], maxsplit=1, flags=re.M)[0]
    return [[v.strip() for v in row[2:].split("|")] for row in section.splitlines() if row.startswith("- ")]


def passed(entry):
    return len(entry) == 6 and entry[-1] == "通过" and not any(
        v.lower() in {"", "-", "…", "todo", "tbd", "待验", "待验证", "未验证", "跳过"}
        for v in entry
    )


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
        errors.extend(review_errors(task, path))
    return errors


def review_errors(task, path):
    errors = journey_errors(task, path.read_text())
    entries = acceptance_entries(path)
    if not entries:
        errors.append(task + " 缺少逐项正式验收结果")
    elif not all(passed(entry) for entry in entries):
        errors.append(task + " 每项必须填写目标、版本、入口、结果、恢复验证并通过")
    return errors


# The initial scope cannot shrink when a tool or a feature is added.
LEGACY_TOOLS = {"codex", "claude-code", "agy"}
LEGACY_FEATURES = set("""
安装、检测与登录恢复 首次配置与Mac项目选择 接入指南、节点与工作区 普通会话新建与追问
小刺新话题与追问 今天发起与追问 切换工具、保留与恢复话题 轻量问答与执行模式
模型选择与推理强度 排队、并发与进度回传 运行中追加与取消 收件箱、待办与会话交接
外部历史与活跃会话发现 外部会话接管与续聊 原生分支与历史恢复 权限隔离与逐步审批
只读执行与独立复核 角色预设与常驻Agent 团队派工、便签与回收 Goal启停与交付验收
PD和UX巡检 工作流与技能调用 手动与定时触发 消息规则与确认回复 开发订阅与Studio交付
远程配对、断线重连与防重 桌面与手机网页 Android入口与通知回跳
""".split())


def coverage_errors(document, tools, states, contexts):
    rows = [[cell.strip() for cell in line.strip("|").split("|")]
            for line in document.splitlines() if line.startswith("|")]
    if len(rows) < 3 or rows[0][:2] != ["验收项", "功能任务"] or rows[2][:2] != ["接入任务", "—"]:
        return ["Agent 接入表缺少标题或接入任务"]
    names = rows[0][2:]
    if not tools or set(names) != tools or len(names) != len(tools):
        return [f"Agent 接入表列与节点不一致，应为 {sorted(tools)}"]
    if any(len(row) != len(rows[0]) for row in rows):
        return ["Agent 接入表列数不一致"]
    errors = []
    agents = dict(zip(names, rows[2][2:]))
    for name, owner in agents.items():
        if owner not in states and not (owner == "存量" and name in LEGACY_TOOLS):
            errors.append(name + " 缺少有效接入任务")
    features = set()
    records = {}
    for feature, task, *cells in rows[3:]:
        key = feature.replace(" ", "")
        if not key or key in features:
            errors.append("Agent 验收项空白或重复 " + feature)
        features.add(key)
        if task not in states and not (task == "存量" and key in LEGACY_FEATURES):
            errors.append(feature + " 缺少有效功能任务")
        for name, cell in zip(names, cells):
            target = name + " / " + feature
            owners = {agents[name], task}.intersection(states)
            if cell in {"待验", "部分", "缺口", "受阻"}:
                # The newer task adds the intersection to the delivery scope.
                owner = max(owners, key=lambda t: int(t[5:]), default=None)
                if owner and states[owner] not in {"in_progress", "blocked"}:
                    errors.append(owner + " " + target + " 尚未通过，任务必须进行中或受阻")
                continue
            result, _, ref = cell.partition(" ")
            if result != "通过" or ref not in states or not (contexts / (ref + ".md")).is_file():
                errors.append(target + " 缺少有效状态或验收任务")
                continue
            if ref not in records:
                records[ref] = acceptance_entries(contexts / (ref + ".md"))
            entries = [entry for entry in records[ref] if entry[0] == target]
            if len(entries) != 1 or not passed(entries[0]):
                errors.append(ref + " 缺少唯一且通过的正式验收 " + target)
    for key in sorted(LEGACY_FEATURES - features):
        errors.append("Agent 接入表漏项 " + key)
    return errors


def agent_errors(root, current):
    def read(path):
        return (root / path).read_text()

    tools = set(re.findall(r'n\.runtimes\["([^"]+)"\]\s*=', read("internal/node/node.go")))
    adapters = {name for path in (root / "pkg/agent").glob("*.go") if not path.name.endswith("_test.go")
                for name in re.findall(r'func\s+\([^)]+\)\s+Name\(\)\s+string\s*\{\s*return\s+"([^"]+)"', path.read_text())}
    runtime = re.search(r'export type RuntimeName\s*=([^;]+);', read("web/src/types.ts"))
    labels = re.search(r'export const RUNTIME_LABEL[^=]*=\s*\{([^}]+)\}', read("web/src/lib/task.ts"))
    errors = []
    for source, names in [
        ("pkg/agent", adapters),
        ("RuntimeName", set(re.findall(r"""["']([\w-]+)["']""", runtime[1])) if runtime else set()),
        ("RUNTIME_LABEL", set(re.findall(r"""["']?([\w-]+)["']?\s*:\s*["'][^"']+["']""", labels[1])) if labels else set()),
    ]:
        if names != tools:
            errors.append(f"{source} 与节点运行时不一致 {sorted(names ^ tools)}")
    helper = read("scripts/connect-project.command")
    choices = re.search(r"choose from list\s*\{([^}]+)\}", helper)
    options = set(re.findall(r'"([^"]+)"', choices[1])) if choices else set()
    commands = dict(re.findall(r'"([^"\n]+)"\)\s*tool=([\w-]+)', helper))
    expected = {"claude" if name == "claude-code" else name for name in tools}
    if options != set(commands) or set(commands.values()) != expected:
        errors.append("Mac 项目选择器与节点运行时不一致")
    states = dict(re.findall(r"^\| (TASK-\d+) \| [^|]+ \| (\w+) \|", current, re.M))
    path = root / "docs/knowledge/agent-coverage.md"
    if not path.exists():
        return errors + ["缺少 Agent 接入表"]
    return errors + coverage_errors(path.read_text(), tools, states, root / "tasks/context")


def audit(show, delivery_only=False, review=None):
    current = (TASKS / "TASKLIST.md").read_text()
    registered = re.findall(r"^\| (TASK-\d+) \|", current, re.M)
    valid = {k for k in registered if (TASKS / "context" / (k + ".md")).is_file()}
    if review:
        if review not in valid:
            print("未登记任务或缺少上下文", review)
            return 1
        errors = review_errors(review, TASKS / "context" / (review + ".md"))
        print(f"复核 {review}，{len(errors)} 个问题")
        for error in errors:
            print(error)
        return int(bool(errors))
    try:
        baseline = subprocess.check_output(["git", "cat-file", "blob", BASE_LIST], cwd=ROOT, text=True)
    except subprocess.CalledProcessError:
        print("找不到任务清单验收基线，请在包含完整历史的仓库运行检查")
        return 1
    errors = delivery_errors(current, baseline, TASKS / "context")
    errors.extend(agent_errors(ROOT, current))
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


def journey_errors(task, text):
    """Keep every declared outcome across rounds. Only the latest review counts."""
    planned, reviewed, accepted = set(), {}, set()
    errors = []
    missing = {"", "-", "…", "todo", "tbd", "待验", "待验证", "未验证", "跳过"}
    sections = re.split(r"^## ([^\n]+)$", text, flags=re.M)
    for title, body in zip(sections[1::2], sections[2::2]):
        title = title.strip()
        if title not in {"用户路径", "主动复验", "正式验收"}:
            continue
        if title != "正式验收":
            reviewed.clear()
        accepted.clear()
        for row in body.splitlines():
            if not row.lstrip().startswith("- "):
                continue
            values = [v.strip() for v in row.lstrip()[2:].split("|")]
            goal = values[0]
            complete = all(v.lower() not in missing for v in values)
            if title == "正式验收":
                if len(values) == 6 and values[-1] == "通过":
                    accepted.add(goal)
            elif title == "用户路径":
                if len(values) != 3 or not complete:
                    errors.append(task + " 用户路径需填写目标、用户起点和最终结果")
                planned.add(goal)
            else:
                ok = len(values) == 5 and values[-1] == "通过" and complete
                reviewed[goal] = reviewed.get(goal, True) and ok
    if not planned:
        errors.append(task + " 缺少用户路径")
    for goal, ok in reviewed.items():
        if not ok:
            errors.append(f"{task} 主动复验缺项或未通过：{goal}")
    for goal in sorted(planned):
        if goal not in reviewed:
            errors.append(f"{task} 缺少主动复验：{goal}")
        if goal not in accepted:
            errors.append(f"{task} 正式验收未通过或漏列：{goal}")
    return errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list", action="store_true", help="列出全部提交及任务")
    parser.add_argument("--delivery-only", action="store_true", help="仅核对任务与正式验收记录")
    parser.add_argument("--review", metavar="TASK-ID", help="按完成标准检查单个任务，包括进行中任务")
    args = parser.parse_args()
    raise SystemExit(audit(args.list, args.delivery_only, args.review))
