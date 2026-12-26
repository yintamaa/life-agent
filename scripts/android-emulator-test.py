"""Exercise a fresh disposable local emulator through Android UI Automator."""
import atexit
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request


serial = os.environ.get("MOKI_EMULATOR_SERIAL", "")
if not re.fullmatch(r"emulator-[0-9]+", serial):
    sys.exit("Use the temporary emulator created by make test-local")


def adb(*args):
    return subprocess.check_output(["adb", "-s", serial, *args], timeout=30).decode("utf-8", "replace")


def shell(*args):
    return adb("shell", *args)


def snapshot(stream):
    stream.write(b"\x01")
    stream.flush()
    header = stream.read(4)
    if len(header) != 4:
        raise ConnectionError("UI reader disconnected")
    size = int.from_bytes(header, "big")
    if not 0 < size <= 16 * 1024 * 1024:
        raise ConnectionError("Invalid UI snapshot or disconnected test device")
    data = stream.read(size)
    if len(data) != size:
        raise ConnectionError("Incomplete UI snapshot")
    return json.loads(data)


def start_reader():
    name = os.environ["MOKI_LOCAL_DEVICE"]
    adb("install", "-t", os.path.join(os.environ["RUNNER_TEMP"], "snapshot/snapshot.apk"))
    proc = subprocess.Popen(["adb", "-s", serial, "shell", "am", "instrument", "-w",
                             "-e", "name", name, "local.moki.snapshot/.Snapshot"])
    atexit.register(proc.terminate)
    port = int(adb("forward", "tcp:0", "localabstract:" + name))
    atexit.register(adb, "forward", "--remove", f"tcp:{port}")
    deadline = time.monotonic() + 12
    while True:
        if proc.poll() is not None:
            raise RuntimeError("UI reader exited during startup")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=8) as conn:
                stream = conn.makefile("rwb")
                try:
                    snapshot(stream)
                    atexit.register(stream.close)
                    return stream
                except Exception:
                    stream.close()
                    raise
        except OSError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.15)


def find(label, tap=False, match="exact", clickable=False, bounds=False, timeout=45, alongside=None):
    alternatives = label if isinstance(label, tuple) else (label,)
    end = time.monotonic() + timeout
    report = time.monotonic() + 5
    labels = []
    previous = None
    while time.monotonic() < end:
        if time.monotonic() >= report:
            print(f"Waiting for {label!r}, {end - time.monotonic():.0f}s remaining", flush=True)
            report = time.monotonic() + 10
        nodes = snapshot(reader)
        labels = []
        for node in nodes:
            values = [node.get("text", ""), node.get("content-desc", ""), node.get("resource-id", ""), node.get("class", "")]
            labels.extend(v for v in values if v)
            if not any((name in v if match == "contains" else name == v) for name in alternatives for v in values):
                continue
            if clickable and node.get("clickable") != "true":
                continue
            if tap:
                left, top, right, bottom = map(int, re.findall(r"-?\d+", node["bounds"]))
                if left >= right or top >= bottom:
                    continue
                # Opening the IME or a bottom sheet can move a WebView control
                # between the accessibility snapshot and the actual tap.
                target = (values, node["bounds"])
                if target != previous:
                    previous = target
                    break
                # Check both native actions in the snapshot used for the tap.
                # A later dump might already show the connected workspace.
                if alongside:
                    if not can_tap(node, label):
                        raise RuntimeError(f"{label!r} is not enabled for taps")
                    if not any(can_tap(n, alongside) for n in nodes):
                        raise RuntimeError(f"{alongside!r} is unavailable while tapping {label!r}")
                shell("input", "tap", str((left + right) // 2), str((top + bottom) // 2))
            print("Checked", label, flush=True)
            return node.get("bounds" if bounds else "text")
        else:
            previous = None
        time.sleep(0.25 if previous else 0.12)
    # Include the editor and any inline errors above the navigation bar.
    visible = [value for value in labels if not value.startswith("android.widget.") and value != "android.view.View"]
    raise RuntimeError(f"Missing {label!r} on test emulator. Last visible controls: {visible[-24:]}")


def can_tap(node, name):
    if node.get("text") != name or node.get("enabled") != "true" or node.get("clickable") != "true":
        return False
    left, top, right, bottom = map(int, re.findall(r"-?\d+", node["bounds"]))
    return left < right and top < bottom


def new_session_in_notes(first=False):
    find("新建会话", tap=True)
    if first:
        find("节点 / 工作区，simulator / sample", tap=True, match="contains")
        find("notes / simulator", tap=True, match="contains")
    find("节点 / 工作区，simulator / notes", match="contains")


def check_new_session_row(project):
    toolbar = [f"节点 / 工作区，simulator / {project}", "运行工具，Codex", "模型，跟随默认", "思考等级，工作台默认（高）", "发送"]
    # The IME moves the whole toolbar. Compare controls from one frame only.
    deadline = time.monotonic() + 45
    while True:
        nodes = snapshot(reader)
        row = {}
        for node in nodes:
            values = (node.get("text", ""), node.get("content-desc", ""))
            for label in toolbar:
                if any(label == v if label == "发送" else label in v for v in values):
                    row.setdefault(label, node["bounds"])
        if len(row) == len(toolbar):
            break
        if time.monotonic() >= deadline:
            raise RuntimeError(f"Missing new session controls: {set(toolbar) - row.keys()}")
        time.sleep(0.12)
    centers = []
    end = 0
    for label in toolbar:
        bounds = row[label]
        left, top, right, bottom = map(int, re.findall(r"-?\d+", bounds))
        if left < end - 1 or left >= right or top >= bottom:
            raise RuntimeError(f"Overlapping or empty new session control: {label} {bounds}, previous end {end}")
        centers.append((top + bottom) / 2)
        end = right
    if max(centers) - min(centers) > 3:
        raise RuntimeError(f"New session controls wrapped: {centers}")
    print("New session row", project, centers, flush=True)


def switch_workspace_with_draft(draft):
    find(draft)
    find("节点 / 工作区，simulator / notes", tap=True, match="contains")
    find("sample / simulator", tap=True, match="contains")
    find(draft)
    check_new_session_row("sample")


if not os.environ.get("MOKI_LOCAL_DEVICE") or shell("getprop", "ro.kernel.qemu").strip() != "1":
    raise RuntimeError("Requires the disposable Android emulator created by test-local.sh")
if os.environ["MOKI_LOCAL_DEVICE"] not in adb("emu", "avd", "name").splitlines():
    raise RuntimeError("Unexpected Android test device")
package = "io.github.yintamaa.lifeagent"
component = package + "/.MainActivity"
previous = os.environ.get("UPGRADE_FROM")
current = os.environ.get("UPGRADE_TO")


def signed_apk(version):
    return os.path.join(os.environ["RUNNER_TEMP"], "android-v" + version, "life-agent.apk")


def update_status(expected, catalogue):
    """Use the real retry action for transient network errors on the disposable emulator."""
    network_error = "无法获取正式版本"
    for attempt in range(3):
        result = find((expected, network_error), match="contains")
        if result.startswith(expected):
            return True
        # Check only the public endpoint. Never pass credentials to the app or log response bodies.
        url = "https://api.github.com/" + catalogue + "/releases?per_page=50"
        req = urllib.request.Request(url, headers={"User-Agent": "Moki-Android"})
        try:
            with urllib.request.urlopen(req, timeout=10) as response:
                print("Public catalogue on runner:", response.status, flush=True)
        except urllib.error.HTTPError as error:
            print("Public catalogue on runner:", error.code, "remaining:",
                  error.headers.get("X-RateLimit-Remaining"), flush=True)
        except (OSError, ValueError) as error:
            print("Public catalogue on runner:", type(error).__name__, flush=True)
        if attempt < 2:
            time.sleep(3)
            find("重试", tap=True)
    return False


def reopen_and_keep_hub(*, retry=False):
    """The disposable Hub delays the document and fails the second launch."""
    shell("am", "force-stop", package)
    shell("am", "start", "-W", "-n", component)
    if retry:
        find("暂时连不上工作台")
        before = find("切换工作台", bounds=True)
        find("重试", tap=True)
        find("正在重试…")
        if find("切换工作台", tap=True, bounds=True, alongside="查看连接状态") != before:
            raise RuntimeError("Retry moved the Hub switch")
    else:
        find("切换工作台", tap=True, alongside="手机设置")
    find("保留当前连接", tap=True)


def verify_public_entries():
    # These pages are served by the paired Hub. Check them on both the
    # signed release and debug build without requiring a project account.
    find("更多页面", tap=True)
    find("记忆", tap=True)
    find("挂链接", tap=True)
    find("当前文档", match="contains")
    find("当前目录", tap=True, match="contains")
    find("飞书 Wiki 节点或云盘文件夹", match="contains")
    find("关闭", tap=True)
    find("更多页面", tap=True)
    find("研发", tap=True)
    find("飞书项目交付", tap=True)
    find("从飞书项目工作项开始", match="contains")


def check_phone_actions():
    # Text bounds are narrower than the links. Their centers should be evenly spaced.
    centers = []
    for label in ("待我审批", "手机设置", "刷新"):
        left, top, right, bottom = map(int, re.findall(r"-?\d+", find(label, bounds=True)))
        centers.append(((left + right) / 2, (top + bottom) / 2))
    (x1, y1), (x2, y2), (x3, y3) = centers
    if not x1 < x2 < x3 or abs(x1 + x3 - 2 * x2) > 5 or max(y1, y2, y3) - min(y1, y2, y3) > 4:
        raise RuntimeError(f"Misaligned phone actions: {centers}")
    print("Phone actions", centers, flush=True)


def verify_remote_project():
    """Drive the second Hub's real paired node. Only the T3 CLI is a fixture."""
    find("新建会话", tap=True, clickable=True)
    find("节点 / 工作区，simulator / sample", tap=True, match="contains")
    find("执行电脑 · studio", match="contains")
    marker = sys.argv[3] + ".node"
    try:
        with open(marker, "x", encoding="utf-8"):
            find("已离线 · studio", match="contains")
    finally:
        os.unlink(marker)
    # No tap on refresh, no dismissal of the menu.
    find("执行电脑 · studio", tap=True, match="contains")
    find("没有可选的工作区")
    find("添加工作区", tap=True)
    find("Shared", tap=True, match="contains")
    find("existing", tap=True, match="contains")
    find("使用此文件夹", tap=True)
    find("节点 / 工作区，studio / existing", tap=True, match="contains")
    find("添加工作区", tap=True)
    find("新建项目", tap=True)
    find("项目名称", match="contains")
    shell("input", "text", "android182")
    find("创建并选用", tap=True, clickable=True)
    find("节点 / 工作区，studio / android182", match="contains")
    find("运行工具，选择工具", tap=True, match="contains")
    find("T3 Code / 在此项目启用", tap=True, match="contains")
    find("运行工具，T3 Code", match="contains")
    find("android.widget.EditText", tap=True, clickable=True)
    shell("input", "text", "hello182")
    find("发送", tap=True, clickable=True)
    find("ok")
    find("android.widget.EditText", tap=True, clickable=True)
    shell("input", "text", "again182")
    find("发送", tap=True, clickable=True)
    find("continued")
    find("返回", tap=True)
    find("新建会话", tap=True, clickable=True)
    find("节点 / 工作区，studio / android182", match="contains")
    find("返回", tap=True)
    print("Paired project browser, bind, create, tool selection and follow-up passed", flush=True)


def verify_workspaces(draft):
    """Use only UI for pairing and switching, and a disposable second Hub."""
    find("更多页面", tap=True)
    find("切换工作台，当前为测试工作台", tap=True, match="contains")
    find("测试工作台 · 当前")
    find("本机备注", tap=True)
    find("android.widget.EditText", tap=True)
    shell("input", "text", "Desk185")
    find("保存", tap=True)
    find("Desk185 · 当前")
    find("保留当前连接", tap=True)
    find("切换工作台，当前为Desk185", tap=True, match="contains")
    find("添加工作台", tap=True)
    find("输入配对码或粘贴邀请", tap=True)
    find("android:id/edit", tap=True)
    shell("input", "text", sys.argv[2])
    shell("input", "keyevent", "KEYCODE_ENTER")
    find("切换工作台，当前为书房电脑", match="contains")
    find("新建会话", clickable=True)
    verify_remote_project()
    find("切换工作台，当前为书房电脑", tap=True, match="contains")
    find("书房电脑 · 当前")
    find("Desk185", tap=True)
    find("切换工作台，当前为Desk185", match="contains")
    find("继续草稿", tap=True)
    find(draft)
    find("返回", tap=True)
    find("切换工作台，当前为Desk185", tap=True, match="contains")
    find("本机备注", tap=True)
    find("Desk185", tap=True)
    shell("input", "keyevent", "KEYCODE_MOVE_END")
    shell("input", "keyevent", *(["KEYCODE_DEL"] * len("Desk185")))
    find("保存", tap=True)
    find("测试工作台 · 当前")
    find("保留当前连接", tap=True)
    print("Local nickname updated, isolated across workspaces, draft preserved, cleared in place", flush=True)
    find("切换工作台，当前为测试工作台", tap=True, match="contains")
    try:
        with open(sys.argv[3], "w", encoding="utf-8"):
            find("书房电脑", tap=True)
            find("暂时连不上书房电脑", match="contains")
            find("测试工作台 · 当前")
    finally:
        os.unlink(sys.argv[3])
    find("书房电脑", tap=True)
    find("切换工作台，当前为书房电脑", tap=True, match="contains")
    find("测试工作台", tap=True)
    find("切换工作台，当前为测试工作台", match="contains")
    find("继续草稿")
    print("Two paired workspaces: isolated draft, switch back, HTTP 503 kept original host and retry succeeded", flush=True)


def verify_paired_release():
    # Never grant installation privileges. The signed file was independently
    # verified on the host. Replace only the app on this disposable device.
    find("运行概览")
    new_session_in_notes(first=True)
    find("android.widget.EditText", tap=True, clickable=True)
    shell("input", "text", "upgrade162")
    switch_workspace_with_draft("upgrade162")
    find("返回", tap=True)
    find("继续草稿")
    if previous:
        adb("install", "-r", signed_apk(current))
    for retry in (False, True):
        reopen_and_keep_hub(retry=retry)
        find("运行概览")
        find("继续草稿", tap=True)
        find("upgrade162")
        check_new_session_row("sample")
        find("返回", tap=True)
        find("运行概览")
    print("Signed APK kept the draft and pairing through delayed launch, HTTP 503 and retry")
    find("会话", tap=True, clickable=True)
    find("后台同步样例", match="contains")
    verify_public_entries()
    verify_workspaces("upgrade162")
    find("更多页面", tap=True)
    find("手机设置", tap=True)
    find("检查更新 · " + current, tap=True, match="contains")
    find("小刺 Moki · " + current)
    if not update_status("已是最新版本。", "repositories/1462523931"):
        raise RuntimeError("Pairing retained, but current release check failed")
    find("关闭", tap=True)
    find("局域网   使用中", match="contains")
    find("Tailscale   未配置", match="contains")
    versions = f"{previous} -> {current}" if previous else current
    print(f"Signed {versions}: pairing, task history and update check preserved")


reader = start_reader()
adb("install", signed_apk(previous or current) if current else "android/app/build/outputs/apk/debug/app-debug.apk")
shell("am", "start", "-W", "-n", component)
find("扫码连接")
before = find("刷新附近的 Hub", bounds=True)
state = find(("暂未发现可加入的 Hub", "无法查找局域网设备", "连接 · 小刺", "申请加入 · 小刺", "局域网 · 配对", "Tailscale · 配对", "Tailscale · 免输码", "Tailscale · 申请免输码"), match="contains")
if state == "暂未发现可加入的 Hub" and find("刷新附近的 Hub", bounds=True) != before:
    raise RuntimeError("The empty discovery status moved the refresh button")
find("检查更新 · ", tap=True, match="contains")
find("小刺 Moki · ", match="contains")
if previous:
    find("小刺 Moki · " + previous)
    legacy = previous in {"0.5.0", "0.6.0", "0.6.1", "0.6.2", "0.6.3"}
    catalogue = "repos/yintamaa/life-agent" if legacy else "repositories/1462523931"
    if os.environ["GITHUB_REPOSITORY"].endswith("/moki-xiaoci") and legacy:
        checked = update_status("无法核实正式版信息", catalogue)
        if checked:
            print("Legacy catalogue stopped at the rename. Testing manual recovery.")
    else:
        checked = update_status("新版本 " + current, catalogue)
        if checked:
            find("下载并安装", tap=True)
            find("安装包已校验", match="contains", timeout=190)
    if not checked:
        print("Legacy release check failed. Exercising manual recovery before reporting failure.", flush=True)
find("关闭", tap=True)
find("输入配对码或粘贴邀请", tap=True)
find("粘贴邀请")
find("android:id/edit", tap=True)
shell("input", "text", sys.argv[1])
shell("input", "keyevent", "KEYCODE_ENTER")
pairing_result = ("运行概览", "未连上电脑")
if find(pairing_result, match="contains").startswith("未连上电脑"):
    print("First pairing request failed; retrying the visible request once", flush=True)
    find("请求配对", tap=True)
    time.sleep(0.35)  # Let the retry replace the previous error screen.
    if find(pairing_result, match="contains").startswith("未连上电脑"):
        raise RuntimeError("Pairing failed twice. Check emulator connectivity to the local Hub (10.0.2.2).")
if current:
    verify_paired_release()
    if previous and not checked:
        raise RuntimeError("Legacy release check failed after retries")
    sys.exit(0)
find("运行概览", tap=True)
find("Agent 动态", match="contains")
find("关闭概览", tap=True)
find("查看小刺答复", tap=True, match="contains")
find("纪要草稿已备好", match="contains")
find("继续对话", tap=True, match="contains")
find("历史对话", match="contains")
find("来自今日重点", match="contains")
find("纪要草稿已备好", match="contains")
print("Today receipt and current assistant topic", flush=True)
verify_public_entries()
find("会话", tap=True, clickable=True)
find("会话动态")
find("示例任务已停止", match="contains")
find("图标对比 [图片] 小刺头像", match="contains")
find("空闲 未配对终端样例", tap=True, match="contains", clickable=True)
find("这个 agy 终端未配对", match="contains")
find("如何接入", tap=True, match="contains")
find("agy --conversation 11111111", match="contains")
find("返回", tap=True)
find("会话动态")
find("直连窗口样例", tap=True, match="contains", clickable=True)
find("断开连接", clickable=True)
if any("原会话已连接" in str(node) for node in snapshot(reader)):
    raise RuntimeError("A connected window still shows a permanent success message")
find("android.widget.EditText", tap=True, clickable=True)
shell("input", "text", "keep183")
find("断开连接", tap=True, clickable=True)
find("原会话未连接")
find("重新连接", tap=True, clickable=True)
find("断开连接", clickable=True)
find("keep183")
find("返回", tap=True)
find("会话动态")
new_session_in_notes(first=True)
check_new_session_row("notes")
find("返回", tap=True)
find("会话动态")
find("筛选会话", tap=True)
find("已隐藏", tap=True)
find("查看 0 条会话", tap=True)
find("没有匹配的会话", match="contains")
find("清除筛选条件", tap=True, match="contains")
find("筛选会话", tap=True)
find("紧凑模式", match="contains")
shell("input", "keyevent", "KEYCODE_BACK")
find("搜索会话", tap=True)
find("搜正文")
shell("input", "text", "nomatch157")
find("没有匹配的会话", match="contains")
find("清除并收起搜索", tap=True)
find("搜索会话")
find("后台同步样例", tap=True, match="contains")
find("已打开运行任务", match="contains")
find("重试加载图片 · 配图", tap=True, match="contains")
find("查看大图 · 配图", tap=True, match="contains")
find("放大", tap=True)
shell("input", "keyevent", "KEYCODE_BACK")
find("已打开运行任务", match="contains")
find("返回", tap=True)
find("会话动态")
find("用量统计", tap=True)
find("会话", clickable=True)
find("套餐额度", tap=True)
# The final quota request closes the fixture’s event window. Allow one
# background refresh (sessionSync.ts polls every 5s) while away.
refresh_by = time.monotonic() + 5.5
find("工具响应超时", match="contains")
find("仍显示上次结果", match="contains")
find("剩余 51%", match="contains")
time.sleep(max(0, refresh_by - time.monotonic()))
find("重试查询 Codex", tap=True, match="contains")
find("剩余 0%", match="contains")
find("剩余 73%", match="contains")
shell("input", "keyevent", "KEYCODE_BACK")
find("会话", tap=True, clickable=True)
find("后台同步样例", tap=True, match="contains")
find("切页期间的新进度", match="contains")
find("android.widget.EditText", tap=True, clickable=True)
shell("input", "text", "draft131")
find("draft131")
shell("input", "keyevent", "KEYCODE_BACK")
editor_before_stop = find("draft131", bounds=True)
stop_bounds = find("停止本轮", tap=True, clickable=True, bounds=True)
try:
    find("模拟停止失败，请重试", match="contains")
except RuntimeError:
    print("Draft bounds before and after stop:", editor_before_stop, find("draft131", bounds=True, timeout=8), flush=True)
    raise
find("draft131")
find("停止本轮", tap=True, clickable=True, match="contains")
find("已取消", match="contains")
send_bounds = find("发送", clickable=True, bounds=True)
if send_bounds != stop_bounds:
    raise RuntimeError(f"Stop {stop_bounds} and send {send_bounds} must share the same target")
find("draft131")
find("返回", tap=True)
find("会话动态")
shell("input", "keyevent", "KEYCODE_BACK")
find("更多页面", tap=True)
find("切换工作台，当前为测试工作台", match="contains")
check_phone_actions()
find("记忆", tap=True)
find("以后周报写两段", match="contains")
find("项目 sample", match="contains")
find("7 天内附带 1 次", match="contains")
find("查看当时的答复", tap=True)
find("匹配消息", match="contains")
find("图标对比", match="contains")
find("返回", tap=True)
find("查看当时的答复")
find("我的偏好", tap=True)
find("小刺单独记住的习惯", match="contains")
find("查看全部记忆", tap=True)
find("以后周报写两段", match="contains")
find("撤销记忆", tap=True)
find("模拟记忆服务中断", match="contains")
find("撤销记忆", tap=True)
find("已撤销，可从归档恢复", match="contains")
find("已归档", tap=True)
find("以后周报写两段", match="contains")
find("恢复记忆", tap=True)
find("当前连接无权修改记忆", match="contains")
find("恢复记忆", tap=True)
find("已恢复记忆", match="contains")
find("撤销记忆", match="contains")
find("更多页面", tap=True)
find("待我审批", tap=True)
find("暂无待审批操作")
shell("input", "keyevent", "KEYCODE_BACK")
find("手机设置", tap=True)
find("检查更新 · ", tap=True, match="contains")
find("小刺 Moki · ", match="contains")
shell("input", "keyevent", "KEYCODE_BACK")
find("局域网   使用中", match="contains")
find("Tailscale   未配置", match="contains")
find("公网中继   未配置", match="contains")
find("立即检测", tap=True)
shell("input", "keyevent", "KEYCODE_BACK")
# The native activity title also says 手机设置 while closing. Only the
# original WebView has the workbench menu and owns the next Back action.
find("切换工作台，当前为测试工作台", match="contains")
find("本机操作")
shell("input", "keyevent", "KEYCODE_BACK")
find("会话", tap=True, clickable=True)
new_session_in_notes()
find("思考等级，工作台默认（高）", tap=True, match="contains")
find("设置默认思考等级", tap=True, match="contains")
find("允许管理", match="contains")
find("返回新会话", tap=True)
find("思考等级，工作台默认（高）", match="contains")
find("android.widget.EditText", tap=True, clickable=True)
shell("input", "text", "draft137")
switch_workspace_with_draft("draft137")
find("模型，跟随默认", tap=True, match="contains")
find("关闭模型")
find("android.widget.EditText", tap=True, clickable=True)
shell("input", "text", "fast")
find("示例快速模型 / sample-fast", tap=True, match="contains")
find("当前模型不支持工作台默认", match="contains")
find("思考等级，默认（低）", tap=True, match="contains")
find("低 / low", match="contains")
shell("input", "keyevent", "KEYCODE_BACK")
find("思考等级，默认（低）", match="contains")
find("返回", tap=True)
find("继续草稿", tap=True)
find("draft137")
find("节点 / 工作区，simulator / sample", match="contains")
find("思考等级，默认（低）", match="contains")
find("返回", tap=True)
find("会话动态")
shell("input", "keyevent", "KEYCODE_BACK")
find("消息", tap=True, clickable=True)
find("尚未连接消息渠道", match="contains")
messages = snapshot(reader)
assert messages and "模拟器会话" not in json.dumps(messages, ensure_ascii=False)
find("如何恢复", tap=True, match="contains")
find("LarkAgentX", match="contains")
find("渠道管理", tap=True)
find("此设备只能查看渠道", match="contains")
find("关闭", tap=True)
find("会话", tap=True, clickable=True)
find("会话动态", tap=True)
find("模拟器会话", tap=True, match="contains")
find("已收到第二页进度", match="contains")
find("思考等级，高", tap=True, match="contains")
find("低 / low", tap=True, match="contains")
find("思考等级，低", match="contains")
# A full-screen preview must not expose the underlying list's search input.
find("android.widget.EditText", tap=True, clickable=True)
shell("input", "text", "reply137")
find("reply137")
shell("input", "keyevent", "KEYCODE_BACK")
find("思考等级，低", match="contains")
shell("input", "keyevent", "KEYCODE_BACK")
find("会话动态")
find("模拟器会话", tap=True, match="contains")
find("已收到第二页进度", match="contains")
find("reply137")
find("思考等级，低", match="contains")
reopen_and_keep_hub()
find("消息")
find("继续草稿", tap=True)
find("draft137")
find("思考等级，默认（低）", match="contains")
find("清空草稿", tap=True)
find("取消", tap=True)
find("draft137")
print("Paired Android WebView reopened without a new invite")
find("Switch to English", tap=True)
find("Clear draft")
# WebView reports the new locale before localStorage reaches disk. Keep
# a short persistence window before forcibly killing the app process.
time.sleep(6)
find("draft137")
reopen_and_keep_hub(retry=True)
find("Messages")
find("Resume draft", tap=True)
find("draft137")
find("切换到中文", tap=True)
find("清空草稿")
find("draft137")
print("Language and unsent draft survived Android restart")
verify_workspaces("draft137")
find("更多页面", tap=True)
find("设置", tap=True)
find("手机连接", tap=True, match="contains")
find("手机设置", tap=True)
find("局域网   使用中", match="contains")
find("Tailscale   未配置", match="contains")
find("公网中继   未配置", match="contains")
print("Paired WebView opened native connection status")
find("重新配对", tap=True)
find("保留当前连接")
find("输入配对码或粘贴邀请", tap=True)
find("android:id/edit", tap=True)
shell("input", "text", "012345678")
find("粘贴邀请")
# With an IME open, Back dismisses it. With a hardware keyboard it already
# returns to the pairing screen.
shell("input", "keyevent", "KEYCODE_BACK")
if find(("返回", "保留当前连接")) == "返回":
    find("返回", tap=True)
find("保留当前连接", tap=True)
find("局域网   使用中", match="contains")
print("Leaving a new pairing attempt kept the current computer")
