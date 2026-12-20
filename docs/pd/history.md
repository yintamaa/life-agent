# 在自己的电脑查看 T3 Code 和 TRAE CLI 历史

想从工作台发起任务或追问，请看[连接项目](../guide.md#t3-code-和-trae-cli)。以下命令只在终端展示本机数据，不注册外部会话，不向 Hub 上传，也不能发送、审批或中断。输出可能含私密内容，请勿贴入公开日志。请使用可信的本地数据。

## T3 Code v0.1.11

在 life-agent 根目录执行。项目路径必须是 T3 登记的根目录。将最后的线程 ID 换成第一步列出的值。

```sh
./bin/lifeagent t3 --project "/项目根目录"
./bin/lifeagent t3 --project "/项目根目录" --thread="线程ID"
```

默认使用 `~/.t3/userdata/statev2.sqlite`，可通过 `T3CODE_HOME` 指定包含 userdata 的可信静态备份。读取最多 500 个主线程，详情显示最近 20 条用户和助手文本。若有写入日志、项目重名或数据库变化，读取会停止。不要删除日志或单独复制正在写入的数据库。也可使用已有的官方 thread list 和 thread show JSON 导出，每份上限 4 MiB。此时填项目 ID。

```sh
./bin/lifeagent t3 --project="项目ID" --list-json list.json
./bin/lifeagent t3 --project="项目ID" --list-json list.json --thread="线程ID" --show-json show.json
```

追加 `--counts` 只打印计数。导入会核对项目、线程与列表归属，无法鉴定导出文件的来源。

## TRAE CLI 离线试读

```sh
./bin/lifeagent trae doctor
./bin/lifeagent trae --root "/离线副本目录" list
./bin/lifeagent trae --root "/离线副本目录" show "会话ID"
```

doctor 只检查安装线索。发现编辑器启动器不代表有独立的 traecli 或 traex。后两条需要 macOS 或 Linux 及 Python 3.11+。使用已授权的绝对目录，不跟随软链接。支持尝试读取 sessions 年月日目录的 rollout JSONL，或单一版本的 state 和 thread_history SQLite 数据库对。数据库优先，需 Python sqlite3 支持 deserialize，且两库均为完整非 WAL 离线副本。单文件上限 128 MiB。不支持实时分页、分叉继承或完整回滚重建。当前仅验证了格式测试和本机 IDE 识别，尚未用真实独立 CLI 的历史验证。

## 移植与验证

- Go 标准库包 `pkg/t3read` 提供 `Decode(projectID, threadID, list, show)` 和 `Snapshot(ctx, db, root, threadID)`。宿主提供只读的稳定数据库连接、目录与文件检查、超时和输出限制。仓库宿主复用已有的 SQLite 驱动。
- `pkg/traediag` 提供 `Diagnose(path, appDirs...)` 和 `Read(ctx, python, args, out, diag)`。Go 使用标准库，嵌入 Python 标准库脚本。可单独调用 `trae_sessions.read_sessions(root, session_id)`。宿主负责可信解释器、本地目录授权和超时，不允许远程请求传入任意路径。
- 执行 `go test ./cmd/lifeagent ./pkg/t3read ./pkg/traediag` 和 `python3 -B pkg/traediag/test_trae_sessions.py`。testdata 只用于测试，命令不会自动发现或回退到样本。
