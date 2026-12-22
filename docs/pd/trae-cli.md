# TASK-103 · TRAE CLI 离线会话

本次限定修复仅验证合成离线快照。下文 Persona、安装诊断与宿主说明沿用原交付记录，本次未复测或修改宿主。

2026-12-20，基线 `180e46b`。本轮解决已有本地历史却无法列出和查看的阻断。人数未知。仅本地按需发现和读取，不发送、不新建、不恢复、不审批、不中断、不判断在线状态。无须安装或运行 TRAE，无须 Go。

## 先跑随附的合成样本

在工作树根目录用 Unix Python 3.9+ 标准库运行。SQLite 另需 Python 3.11+ 提供 Connection.deserialize、SQLite 3.37+ 与下述离线格式。

```sh
root="$PWD/scripts/trae_sample"
[ -d "$root" ] || root="$PWD/pkg/traediag/testdata"
python3 -B scripts/trae_sessions.py --root "$root" list
python3 -B scripts/trae_sessions.py --root "$root" show demo-1
python3 -B scripts/test_trae_sessions.py -v
```

样本 list 返回 source=jsonl、demo-1 和 Offline sample。show 返回 user 与 assistant 各一条，重复的回复只出现一次。样本为手工构造的算术问答，未复制真实会话。测试还会在隔离树临时目录创建并清理合成 SQLite 数据库。

只在本人主动选定 TRAE 历史范围后，才将 root 换成已授权的绝对目录，例如 `"$HOME/.trae/cli"`。show 使用 list 返回的完整 ID。输出包含本地标题或正文，按敏感内容处理，勿发往日志或外部服务。退出 0 输出 JSON，读取错误退出 2 并在标准错误输出 error 和 recovery，参数错误显示用法。

## 身份和协议证据

- 本地核对 [Persona 0769c83105 第 829 行起](https://github.com/nwverse/persona/blob/0769c83105977e9240670d2372912a23144a388b/docs/integrations/codex.md#L829) 和同版本 `server/internal/agentexec/codex/traex/protocol.go`、`agentexec/builtin/descriptors.go`。Persona 记载启动命令为 `traecli`，使用 `traex` 作为运行时标识，也记载 `traex models --json` 和两种 resume 命令。本轮没有执行它们。可在对应 Persona 仓库用 `git show 0769c83105:docs/integrations/codex.md | sed -n '829,865p'` 复核。
- [官方入门页](https://docs.trae.cn/cli_get-started-with-trae-cli-2?lang=zh) 与 Persona 所引链接一致。本环境代理连接失败、直接 DNS 解析失败、浏览器不可用，未能独立核实官方正文、版本或签名。以上命令依据来自 Persona。
- 本机 Darwin arm64，`command -v traecli`、`command -v traex` 均无命中。仅下文的 Trae CN 3.3.99 IDE 可证实。明确指定的 `~/.trae/cli` 不存在，list 实测退出 2、missing_data。没有真实 CLI 正向样本，也没有接触任何真实用户会话。CLI 缺失时核对节点 PATH 和发行来源，离线查看仍可用。

## 格式、选择规则和恢复

依据均在上述 Persona 版本的 `server/internal/` 下。现有 `pkg/agent.ParseCodexRollout` 主要解 response_item，还会生成工具事件，无法直接覆盖新版消息与分页数据库。为让没有 Go 的复核环境也能运行，独立 Python 模块沿用其消息角色和注入文本过滤规则，以及 `internal/node/outside.go` 的 id/thread_name 索引约定。未引入宿主扫描器。

| 范围 | 已实现 | 验证限制 |
| --- | --- | --- |
| JSONL | 按 sessions/YYYY/MM/DD/rollout-*.jsonl 首条 session_meta.payload.id 列出主会话。可选 session_index.jsonl 只查标题。查看按 ID 匹配，读取 history_mutation.display_completions[].item、event_msg/item_completed 及旧 response_item | 字段参考 transcript/codex_test.go 第 127 行起。按轮次与 item ID 去重，旧格式镜像按同轮角色与文本一对一过滤。排除已标记子代理、工具及思考。未实现回滚、分叉继承和完整历史投影 |
| SQLite | Persona 记录 0.215 可优先使用数据库。任一 state_N.sqlite 或 thread_history_N.sqlite 存在即走数据库，两个 N 可不同。list 返回 threads 未归档主线程前，校验两库文件头、页长、有效总页数、非 WAL 状态、必要表与查询列。show 按 thread_turns 与 thread_items 的 rollout_ordinal 排序，解 item_json | 对照 node/traex_history_test.go、codex_appdb_test.go、codex_apphistory_test.go 及 agentexec/codex/codexhistory/write.go。仅静态非 WAL 快照，列表不保证详情可解。未实现实时分页、跨库一致性验证、混合存储合并或变更监听 |

- `missing_data`、`not_found` 时核对选定目录及主会话 ID。空目录、仅有索引或只有子线程不能提供主会话。读取失败 `read_failed` 时检查已有权限和文件是否稳定。无需提权。
- `unsupported_format` 时检查首行、格式、消息类型或是否尚无可显示文本。无效首行可使整次扫描失败。重复会话标识、多个版本库触发 `ambiguous`，应选择单套一致数据。缺库、无效 SQLite 签名、无法读取的库结构、缺表或缺查询列返回 `unsupported_sqlite`。检测到日志旁文件或任一库文件头偏移 18、19 的读写格式不是 01/01 时返回 `unstable_sqlite`，包括没有旁文件的 WAL 头 02/02。请重新选择同一时点的完整、静态、非 WAL 数据库对，不删除日志或改写库头。失败时退出 2，标准输出为空，错误和恢复建议写入标准错误，不回退旧 JSONL。
- `root_required`、`unsafe_path` 时选择无链接的绝对目录。逐级使用目录文件描述符和 O_NOFOLLOW，拒绝路径跳转、软链接、多硬链接文件和特殊文件。忽略记录提供的路径，不读认证文件、进程环境或日志。SQLite 只在内存中反序列化查询，禁止写入，源目录不生成 WAL、SHM、缓存或投影。单文件上限 128 MiB，JSONL 单行上限 8 MiB，超限 `too_large`。适用于可信离线数据，内存开销随样本增大。

### 第二次返工 · 历史库列表校验

改前 `list` 只对历史库做文件安全检查，状态库正常就可能列出无法查看的会话。保留同 ID 的可读 JSONL，运行 `python3 -B scripts/test_trae_sessions.py -k list_history -v`。旧版在无旁文件 WAL、错误签名、仅剩 100 字节库头、缺 thread_items、缺 thread_turns、缺 item_json 六种情况下均误报成功。修复后六种情况均拒绝，测试同时断言无回退输出、提供恢复建议、文件内容及修改时间不变。

`list` 与 `show` 共用 snapshot，依次将两个数据库读入内存。列表用详情查询加 `LIMIT 0` 核实历史表和列，不取消息行，不做全库页完整性检查。单条 item_json 损坏时列表仍可成功，查看该会话时才报告 `unsupported_format`。本轮仅使用合成离线库。

- `python3 -B scripts/test_trae_sessions.py -v` 在 Python 3.15.2、SQLite 3.54.1 下 16 项通过，含正常 SQLite、JSONL 列出和查看。
- `/usr/bin/python3 -B scripts/test_trae_sessions.py` 在 Python 3.9.6 下 11 项通过，因没有 deserialize 跳过 5 项，不能据此验收 SQLite。

### TASK-103 限定修复 · 末尾截断

首次从列表打开历史时，残缺副本可能让用户看到无法打开的会话。用原脚本 `6c61e8ca02b1` 和测试中的合成库对复现。历史库 12288 字节，每页 4096 字节，保留同 ID 的可读 JSONL。每次从完整副本末尾独立删除指定字节，再运行 `list` 和 `show demo-1`。

| 删除字节数 | 改前 list / show 退出码 | 改后 list / show 退出码 |
| --- | --- | --- |
| 1 | 0 / 0 | 2 / 2 |
| 2048 | 0 / 2（unsupported_format） | 2 / 2 |
| 4096 | 2 / 2 | 2 / 2 |

两个库共用的 snapshot 在反序列化前按 [SQLite 文件格式](https://www.sqlite.org/fileformat2.html#in_header_database_size) 检查 100 字节头和文件长度。偏移 16 的两字节大端页大小允许 512 至 32768 的二次幂，编码 1 表示 65536。文件必须包含完整页。偏移 28 的四字节大端页数仅在非零且偏移 24 和 92 的四字节计数值相等时有效，此时必须与实际页数相等。否则按文件长度推算，无法仅凭头部识别整页丢失。没有逐页扫描，也不保证等长损坏或全部消息可解。

改后上述六次均无标准输出，标准错误含 `unsupported_sqlite` 和 recovery。请重新取得同一时点的完整非 WAL 离线数据库对，重新选择该目录运行 list 和 show。不要补零、改头或删除日志。测试核对原文件内容和修改时间不变，未回退 JSONL。

- Darwin arm64，Python 3.15.2、SQLite 3.54.1，`python3 -B scripts/test_trae_sessions.py -v` 20 项通过。含全部八种页大小、非法编码、有效页数不符、零页数、过期页数、原六类异常及正常 JSONL 和 SQLite。单测截断可加 `-k truncated_pages`。
- `/usr/bin/python3 -B scripts/test_trae_sessions.py` 在 Python 3.9.6 下通过 11 项，缺少 deserialize 跳过 9 项。仅用仓库合成样本，不涉及真实 CLI、账号、发送或控制。下一缺口是经授权的真实静态快照兼容性。

## 可选的安装诊断

仓库根目录运行 `GOPROXY=off go run ./cmd/trae-doctor`。Go 1.26+，仅标准库和本地包。退出 0 表示已输出 JSON。只查文件元数据，不执行候选、不读取会话或配置、不联网，输出不含本地路径。

| status | 解读和下一步 |
| --- | --- |
| missing | 范围内无匹配，核对官方名称和节点 PATH |
| ide_only | 仅有 IDE 布局，核对独立发行包 |
| ide_launcher_only | 有包内启动器，不能据此启用 Agent |
| candidate_unverified | 有执行位的同名文件，先对照官方来源、版本和协议 |
| not_executable | 目录或无执行位，检查 PATH 顺序和发行包完整性，勿直接改权限 |
| inconclusive | 元数据失败且无其他线索，检查链接循环和目录可访问性后以原权限重试 |

同时查看 incomplete 和 path_hits。前者为 true 时结果可能不完整。按候选、不可执行、启动器、IDE 的次序汇总。诊断器的七项能力均为 false，表示它只检查安装线索。离线读取由上面的独立命令提供。

Unix 绝对 PATH 目录中按名称取首个有执行位的常规文件。优先检查 traecli、traex，也检查 trae、trae-cn、trae-cli、traecn、trae-agent、trae-solo、solo-cli、solo。同名一律仅作候选。macOS 另查系统与用户 Applications 下 Trae / Trae CN（含大写 TRAE）的 Electron、out/cli.js 和包内 bin 固定文件，用文件身份匹配 PATH 软链接。布局不证明签名。复制出的启动器可能成为待核实候选。相对目录、别名、断链、ACL、实际能否运行和其他安装位置不在保证范围。

## 改前复现及静态核验

`git grep -i trae 180e46b -- pkg internal cmd` 无命中。Node.Info 只检测已注册运行时，无法解释装有 IDE 却不见对应运行时。改前的独立诊断也只能说明 IDE 存在，无法列出已有会话。

```sh
app='/Applications/Trae CN.app/Contents'
for key in CFBundleShortVersionString CFBundleIdentifier CFBundleExecutable; do
  plutil -extract "$key" raw "$app/Info.plist"
done
base="$app/Resources/app"
grep -nE 'ELECTRON=|CLI=|ELECTRON_RUN_AS_NODE=' "$base/bin/trae-cn"
shasum -a 256 "$base/bin/trae-cn"
grep -oE 'new-window|install-extension|session/resume' "$base/out/cli.js" | sort | uniq -c
```

本机 Darwin arm64，实测 3.3.99、cn.trae.app、Electron。脚本 SHA-256 为 `211c6adc24428600b3bd8bb720cf59a65e641c25d7f14a14676ddb3bf1d13f1f`。第 32、33、38 行用 MacOS/Electron 和 ELECTRON_RUN_AS_NODE=1 运行 Resources/app/out/cli.js 并转发参数。后者出现 new-window 2 次、install-extension 4 次，未匹配 session/resume。仅证实 trae-cn 是 IDE 命令入口。字符串未命中无法排除其他实现。

## 验证

沿用上面的 base，在隔离工作树根目录执行。临时目录仅供本次复核。

```sh
check=$(mktemp -d "$PWD/.trae-verify.XXXXXX")
export GOWORK=off GOPROXY=off GOTOOLCHAIN=local TMPDIR="$check"
export GOCACHE="$check/cache" GOMODCACHE="$check/modcache"
go build -o "$check/trae-doctor" ./cmd/trae-doctor
"$check/trae-doctor"
PATH="$base/bin" "$check/trae-doctor"
go test -race ./pkg/traediag ./cmd/trae-doctor
go vet ./pkg/traediag ./cmd/trae-doctor
mkdir "$check/standalone"
cp pkg/traediag/*.go "$check/standalone/"
(cd "$check/standalone" && go mod init example.com/check && go test -race -cover -v ./...)
```

Go 1.27.3。两次真实入口 JSON 断言通过。默认 PATH 为 ide_launcher_only、空命中。仅第二个子进程使用真实包内 bin，仍为 ide_launcher_only，命中 trae-cn / ide_launcher。均无检查错误，七项能力全关。

独立模块 10 个场景通过（含 traecli 和 traex 同名候选），语句覆盖率 95.2%。模拟空目录、IDE 布局、包内启动器、别名、无关程序、两者并存、无执行位、链接循环，另用真实可执行文件 /usr/bin/true 的临时别名验证同名误判。未验证真实独立 CLI 可用。仓库 race 和 vet 通过，命令包由构建和以上实测覆盖。

## 宿主待接线

复制 `pkg/traediag` 即可移植。仓库内导入 `github.com/yintamaa/life-agent/pkg/traediag`，调用 `report := traediag.Diagnose(os.Getenv("PATH"), "/Applications", userApplications)`。宿主提供可信本地目录、控制访问、按需刷新并本地展示 status、gap、recovery。避免远端传入任意扫描路径。

T3 维护者可在 `internal/node/node.go` 的 Node.Info 旁另设按需诊断入口，避开缓存的 Runtimes 列表。未改共享文件，不注册 pkg/agent.Runtime，不接 internal/node/control.go。
只读模块可单独复制 `scripts/trae_sessions.py`，在 Python 中调用 `read_sessions(root)`、`read_sessions(root, session_id)`，捕获 Problem 并查 RECOVERY。Go 宿主可使用固定解释器和脚本路径、独立参数数组按需调用上述 list/show，解析 JSON 并限制输出与执行时间。T3 可在 `internal/node/outside.go` 的 scan 和 events 旁增加显式选择的只读来源，按节点、目录及会话 ID 隔离授权与缓存。禁止加入默认扫描或接受远端任意根路径。下一步优先用获准的真机脱敏快照核实 CLI 版本、WAL 占比和消息顺序。

## 首次返工独立复核

第二角色在同一工作树复测 `git hash-object scripts/trae_sessions.py` 为 `74e3bded1161aec87f0f2e393813c7b108d82879` 的版本。样本 list 和 show 通过，12 项 Python 测试通过。另行复现确认中途出现第二条 session_meta 会拒绝查看，混合格式不丢失非重复旧消息。该结论仅覆盖离线样本。
