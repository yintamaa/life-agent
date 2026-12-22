# TASK-103 · T3 Code 只读接入 · 第一次返工

2026-12-20，基线 `180e46b`，分支 `life-agent/t261220-72c35e`，隔离树 `~/project/life-agent/data/node/worktrees/life-agent/t261220-72c35e`。候选未提交、未发布，待小刺独立复核。按要求只在此留存记录。

## 首次查看的阻断

只用 T3 的新人需要从自己的项目进入正确线程，人数未知。原基线 `git grep -i 't3 code' 180e46b -- cmd internal pkg` 无命中。参照 [Persona](../knowledge/native-harness.md) 和 internal/node/persona 的已加载列表与读取分工，每次打开前重新校验归属。Codex RPC 不能用于 T3。此次只解决误读其他项目或不完整历史的问题。

在本机终端执行，项目路径需为 T3 登记的确切根目录。列表按更新时间倒序，使用原始 ID 打开最近 20 条用户和助手文本，按时间正序。字符串用引号转义，勿在共享日志中显示普通模式输出。

```sh
lifeagent t3 --project "$PWD"
lifeagent t3 --project "$PWD" --thread="$THREAD_ID"
```

已有可信官方导出可直接读取，无需服务或数据库。此时 project 是项目 ID。调用方保证来源，空数组自身不证明归属。

```sh
lifeagent t3 --project="$PROJECT_ID" --list-json "$LIST_FILE"
lifeagent t3 --project="$PROJECT_ID" --list-json "$LIST_FILE" --thread="$THREAD_ID" --show-json "$SHOW_FILE"
```

仅显式调用发现与读取。无新建、发送、续聊、审批、中断、启停、网络连接、Web 或远端节点操作。不会执行 t3。未修改配置、任务表、账号和审批权限。

## 官方契约与真实证据

- 上轮本机 t3 --version 返回 v0.1.11。帮助确认 `t3 thread list --project <路径或ID> --json` 和 `t3 thread show --messages 20 --json <thread>`。上轮 list 在预留回环端口时因 listen EPERM 退出 1，未获成功响应。静态核对 cli.thread.withThreadTools 发现 issueMcpClientSession 使用 full-access，释放时 revokeSession。**本轮未执行官方数据命令**，不读取凭据。
- 本轮只读核对安装包中 makeEntityId、TrimmedNonEmptyString、OrchestratorMcpThreadListItem、OrchestratorMcpThreadDetail 和 OrchestrationV2RunStatus。list 合并分页为数组，不含子代理。show 含 thread 和 messages，消息含 role、runId、text。仅消费归属、标题、状态、角色和文本。线程与项目 ID 去首尾空白后非空，可含斜线、空格、非 ASCII 或前导短横线。title 允许空字符串，缺失和 null 拒绝。列表和详情 status 支持 idle、preparing、queued、starting、running、waiting、completed、interrupted、failed、cancelled、rolled_back。两者状态可随时间变化。
- 本轮最终二进制对已授权的隔离树与仓库根目录分别执行 t3 --counts --project。两次均遇非空 WAL，退出 1，stdout 各 0 字节。服务状态未验证。上轮仅查主文件的零行结果不足以证明项目为空，撤回据此判断。**真实线程数和消息数未知，无真实非空成功证据**。未扫描其他目录或创建线程。

## 改前复现、修复与恢复

1. 保留旧实现，先加入 TestT3Boundaries，在临时 SQLite 库中让两个有效项目共用根目录。原列表和详情错误成功，分别输出 123 和 13 字节。跨项目复用同一线程 ID 时也输出 13 字节。现在同一只读事务内查至多两个有效项目，仅唯一时继续。异常项目键、线程键拒绝。列表排除已删除、归档和子代理线程。详情必须在列表中，消息查询同时关联项目与线程。歧义时改用对应项目 ID 和已有导出。不能靠线程 ID 猜项目。
2. 同一测试仅在 WAL 新增消息时旧实现仍输出 13 字节。现在读取前和返回前检查 WAL 与回滚日志，非空、不可核验或异常类型均拒绝。主库使用 mode=ro、immutable=1、query_only、内存临时存储，前后核对身份、大小和修改时间。不打开源 SHM，不合并、删除或复制日志。官方内部投影非稳定 API。仅支持来源已知的一致静态快照，文件检查无法证明活跃库无并发写入或主文件从未被单独复制。请使用已有一致备份或可信导出，切勿移走 WAL 来通过检查。
3. 无项目提示 --project。未配置快照时核对 T3CODE_HOME（默认 ~/.t3）下 userdata/statev2.sqlite 或用导出。缺命令提示安装和 PATH，不阻断离线历史。无运行记录、无效记录、进程已退出及存在进程分别提示，信号 0 只检查 PID，不投递信号。没有可达性结论。空列表核对项目、归档及时间，空详情核对线程、消息数及时间。异常数据或超限换用较小的兼容导出。每文件 4 MiB，快照最多 500 线程、标题预览 1024 字符、单条 65536 字符。未覆盖附件、工具项和完整历史。
4. T3 子命令在加载 Hub 配置前返回。原先未知位置参数可能落入 Hub，现在全局解析后有多余位置参数即退出 2，包括误写的 `lifeagent -debug t3` 和 `lifeagent T3`。既有合法子命令分派和全局选项保留。未跑全部其他接入端到端。

## 复核步骤

在本隔离树根目录运行。需要匹配的 Go 工具链及本机已有宿主依赖缓存。下面把临时目录和构建缓存放进当前树，独立模块仅用标准库。

```sh
check=$(mktemp -d "$PWD/.t3-check.XXXXXX")
export GOCACHE="$check/cache" GOTMPDIR="$check" TMPDIR="$check" GOPROXY=off GOWORK=off
mkdir "$check/solo"
cp pkg/t3read/*.go "$check/solo/"
(cd "$check/solo" && go mod init example.com/check && go test -race -count=1 ./...)
go test -race -count=1 ./cmd/lifeagent ./internal/node/persona ./pkg/t3read
go build -buildvcs=false -o "$check/lifeagent" ./cmd/lifeagent
"$check/lifeagent" t3 --help
git diff --check
```

Go 1.27.3 darwin/arm64 实测，独立 example.com/check、cmd/lifeagent、internal/node/persona、pkg/t3read 均 ok，构建和差异检查通过。8 个 T3 用例使用模拟数据。TestDecode、TestV0111Contract 覆盖合法长 ID、空标题、状态、异项目和异常 JSON。TestT3Snapshot、TestT3Boundaries 覆盖缺配置、缺命令、模拟发现查看、冲突归属、损坏数据、仅 WAL 可见的新项目与新消息，验证源库、WAL、SHM 字节、身份、大小和修改时间不变。TestT3Dispatch 用子进程运行 main，覆盖帮助、成功导入、错误分派和参数。TestT3State、TestT3Export、TestT3EmptyAndCounts 覆盖运行记录、导入、空历史及脱敏输出。未切换真实服务状态。

**下一优先项**由小刺协调独立复核者提供已授权的最小输入，二选一。无需真实账号或增加权限。

- 已有一致静态 T3CODE_HOME，含一个有效项目、一条可见线程和至少一条文本消息，另需对应根目录及线程 ID。
- 同一项目已有的脱敏真实 list 和 show JSON，保留一致的项目与线程 ID，至少一条文本消息。可验证导入，不能证明数据库或在线通道成功。

设定上述本地变量后只执行对应一组。只保留退出码和计数，不回传原文件、路径、ID 或内容。

```sh
T3CODE_HOME="$SNAPSHOT_HOME" "$check/lifeagent" t3 --counts --project="$PROJECT_ROOT"
T3CODE_HOME="$SNAPSHOT_HOME" "$check/lifeagent" t3 --counts --project="$PROJECT_ROOT" --thread="$THREAD_ID"

"$check/lifeagent" t3 --counts --project="$PROJECT_ID" --list-json "$LIST_FILE"
"$check/lifeagent" t3 --counts --project="$PROJECT_ID" --list-json "$LIST_FILE" --thread="$THREAD_ID" --show-json "$SHOW_FILE"
```

两次退出 0，threads 与详情 messages 均大于 0 才能记为该来源的非空验证通过。

## 移植与文件清单

标准库包 pkg/t3read 的入口为 `h, err := t3read.Decode(projectID, threadID, listBytes, showBytes)` 或 `h, err := t3read.Snapshot(ctx, db, root, threadID)`，列表传空线程及 nil 详情。宿主负责授权、完整静态来源、只读连接、日志文件检查、超时、状态提示和输出。复用已有 modernc.org/sqlite，无新增依赖。

未提交 6 文件为 cmd/lifeagent/main.go、cmd/lifeagent/t3.go、cmd/lifeagent/t3_test.go、pkg/t3read/read.go、pkg/t3read/read_test.go 和 docs/pd/TASK-103-t3.md。
