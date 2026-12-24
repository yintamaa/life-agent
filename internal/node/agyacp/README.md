# Antigravity ACP

`acp.mjs` 是 [nwverse/persona](https://github.com/nwverse/persona/tree/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/integrations/antigravity) 的 MIT 授权构建产物。导出 `lib/acp.js` 的 `AgyAcpClient`、`lib/prompt-session.js` 的 `PromptSession` 和 `lib/map.js` 的权限、提问、回答映射。上游版本、入口和 esbuild 版本固定在 [vendor.sh](vendor.sh)。在已安装 web 依赖的仓库根目录执行 `sh internal/node/agyacp/vendor.sh ../persona` 可以重新生成。不要直接修改生成文件。

在临时目录对固定版本的源码替换宿主名和临时文件标识，每处需唯一匹配。ACP 初始化发送 `name: "moki"` 和 `title: "Moki"`。桥接进程沿用节点的 PATH，不额外加入其他宿主的工具目录。上游的 MCP 工具名、历史记录格式和许可证保持原样。

- [client.go](client.go) 嵌入模块和许可证，启动独立 Node.js 进程。标准输入传递命令，标准输出只接收约定事件。同一连接一次只等待一个命令回执，超时关闭连接。
- [bridge.mjs](bridge.mjs) 处理 ACP 生命周期、增量、当前轮追加、取消和一次性权限请求。固定使用原目录，避免 agy 把临时目录加入工作区。必须传入权限回调，上游客户端的默认策略可能自动授权。没有可用的单次允许选项时取消。
- [control_agy.go](../control_agy.go) 处理 Life Agent 的会话归属、工作目录、审批、并发检查和界面快照。默认不开启 ACP。凭据、模型、上下文和工具执行由本机 agy 管理。

节点运行该通道需要 Node.js 22.13+ 和支持 `session/resume` 的 agy。普通 Go 构建无需重新打包上游。运行 `go test -race ./internal/node -run TestAgyACP -v` 会以模拟的 agy 进程验证实际打包产物，未安装支持 `node:sqlite` 的 Node.js 时跳过。
