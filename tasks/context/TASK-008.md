# TASK-008 外部会话接管、远程干预和小刺派活

在 [TASK-006](TASK-006.md) 的只读发现上增加原会话续聊、追加指令、回答问题、审批与中断，让小刺可以复用用户选定的会话。核实 Persona 的 hook 用途，避免误操作不相关的窗口。

## 2026-12-12 实现与核对

- Persona 本机源码版本 `601daadc10`。登记扫描只负责发现。其 `server/internal/node/globalhooks.go` 说明托管 Claude 使用会话插件，可选全局 hook 只异步上报。`claudebg.go` 与 `claudepeer.go` 还支持 peer、插件与终端控制。`codex_daemon.go` 通过共享服务加入线程。修正 TASK-006 对只读范围的误解。
- 本项目逐个接管、单独授予小刺派活权限。Claude 通过 peer 发消息，可选 PermissionRequest hook 转发新审批。Codex 只加入已加载的共享线程。设计、配置和回退条件见 [协同设计 3.7](../../docs/design-agents.md)。未添加第三方依赖。
- 验证通过：全量 `make test`、前端构建、node/work/api 的 TestOutside 竞态检查、隔离 hub 通过 HTTP 接管和授权模拟会话并经实际 hook 子命令拒绝审批。模拟 socket 和 WebSocket 测试覆盖追加、中断、重复审批、已失效会话、未加载线程、便签回执与旧轮隔离。
- 本机只读核对了 Claude 消息 socket、Codex 已加载线程和构建后页面资源。未向用户工作中的真实会话发送指令。未实测真实模型执行与弹窗，浏览器连接不可用，界面待真机验证。未修改全局 Claude 设置。

## 2026-12-12 使用说明

新增[在手机上管理电脑里的 Agent](../../docs/local-agent-control.md)，用一次命令审批解释会话状态、聊天消息和 Hook 请求的区别，并记录接管、派活授权、验收、超时和撤销行为。已从 README、知识库索引和协同设计链接到该文。
