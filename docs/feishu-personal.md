# 飞书个人会话里的 AI 助手

2026-12-14 · [TASK-020](../tasks/context/TASK-020.md) 已实现本人指令和可选 Messaging v1 适配器。模拟服务验证通过，未接入真实个人网关，未实测本人发送。

## 目标和前提

在普通私聊或群话题中，自己引用一条消息，输入 `/ai 帮我总结问题`。小刺只处理这次请求，结果先落在本地草稿。确认后以本人身份回复到原处，标明 AI 代答。飞书里的这条指令本身对会话成员可见。

现有连接器用 `lark-cli --as user` 读取和发送。当前企业策略限制该应用申请 `im:message.send_as_user`。保留已验证的读取和媒体预览，停止重复申请，不用机器人代发。本人发送的前提是有明确允许本项目使用、支持该账号和目标会话的个人消息服务。尚未确认这一前提。

## Persona 怎样实现

按公开仓库版本 `d8de80f70` 核对。私有插件的当前实现和本租户的适用性均未验证。

- [迁移记录](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/plans/plan-extensions.md#L83-L104) 将 Lark Gateway 描述为以用户身份登录的非官方第三方 Web 客户端。私有进程扩展接入网关，负责消息、收件箱、事件、工具和写入审批。宿主按扩展声明展示能力。安装扩展本身不会带来企业授权。
- [个人指令](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/lark-agent.md#L7-L48) 默认是 `/agent`，前缀可配置，也支持自己真正 @ 自己。只认本人发出的实时消息，排除撤回、过期、重放和代答回流。扩展收集引用及话题上下文，交给 Agent，以本人名义回到原消息并标注 AI 代答。同一话题可续聊，也支持[停止](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/lark-agent.md#L76-L85)。[机器人群内派活](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/bots.md#L552-L559) 是另一条路径。
- [Messaging 协议](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extension-messaging.md#L145-L161) 定义账号、会话、消息和发送回执。[变更事件](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extension-messaging.md#L285-L300) 用于刷新界面。该协议是 Persona 的应用接口，不能假定底层网关实现同一路由。Persona [要求本人设备执行界面写入](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/server/internal/extmgr/messaging_write_gate.go#L10-L17)，Agent 的发送另走连接器审批。

## life-agent 用法

[配置示例](../config.example.yaml)中的两个选项彼此独立，默认均关闭。修改本地配置后重启 hub。

### 在原有 CLI 上使用本人指令

在现有 `feishu` 节点下设置 `commands.agent` 为已配置的 Agent 预设名，`commands.chats` 为允许处理的会话原始 ID 列表。CLI 会话的原始 ID 为本地会话 ID 去掉来源前缀 `feishu:` 的部分。默认同时识别 `/ai` 和 `/agent`，可用 `commands.prefix` 指定单一命令。CLI 只读也能起草。

1. 初次同步完成后，本人在允许的会话发一条纯文字消息，例如引用一条消息并输入 `/ai 总结一下`。只引用时可省略任务文字。其他人能看到原指令。
2. 在 life-agent 原会话的待确认记录或 Agent 运行记录里核对正文和引用。第一次确认启动配置的 Agent。它只收到本次请求和引用文本，缺失的引用会标明。普通来信规则保持原样。
3. 核对并编辑带有 AI 代答标记的草稿。只读时可复制。能写时需要再确认一次才会回复原指令。本人引用原指令发送 `/stop` 可取消待处理或运行中的请求、放弃草稿。已经开始发送的消息无法收回。

指令与消息在同一事务中入库。仅接受服务启动后发出且距今不超过十分钟的本人消息，排除首次回填、编辑、他人、机器人及带代答标记的回流。轮询断线后，仍在此窗口内且从未入库的指令可能进入待确认。当前不支持自己 @ 自己触发、自动续聊或无人确认执行。

### 接入获准的 Messaging v1 服务

只有已获准使用且提供 Persona Messaging v1 的服务才适用。部署方需核实该服务是否允许外部客户端及账号写入。Persona 的设备写入限制仍然生效。当前适配器不提供登录、配对、原始 Lark Gateway 协议或私有扩展。

- 在 `feishu.personal` 设置服务根地址 `endpoint`、固定的 `account` 和 `user_id`。根地址要求 HTTPS 或本机回环地址。由运行环境提供此服务专用的 `LIFEAGENT_FEISHU_PERSONAL_TOKEN`。hub 启动时读取并从子进程环境移除，不将其写入配置、数据库或网页。
- [适配器](../internal/connector/feishu/personal.go)读取 `/api/v1/messaging` 中的 `lark` 来源，校验状态和本人账号。每轮按 `chat_limit` 查会话，首次取每个会话最近一页（最多 100 条），后续按位置翻页。仅覆盖服务会话列表和消息页提供的消息，尚未单独遍历话题回复或接入事件推送。私密、已撤回、无时间的消息不入库。图片和视频按账号、原消息及相对媒体路径读取，视频临时文件上限 512 MiB。
- 启用后替代 CLI 同步。[CLI 和扩展使用不同标识](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/feishu.md#L61-L64)。服务地址、账号、用户共同决定来源，旧消息保留只读，历史媒体需恢复原来源才能读取。切换时应重新配置指令和发送会话列表。
- [发送](../internal/connector/feishu/personal_io.go)同时要求 `feishu.send`、`personal.send_chats` 中的原始会话 ID 和服务明确声明的 `send` 能力。发送前再核对身份，带上 `expect_user`，引用时检查原消息，话题群按话题回复。服务必须执行账号约束及 [client_id 去重](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extension-messaging.md#L191-L192)。同一输入框请求的正文和引用通过摘要校验，工作流按运行 ID 绑定唯一发送。回执不明时不自动重发。
- 复用了 [Persona 公开 SDK](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/sdk/go/wire/wire_gen.go) 中需要的消息类型，保留了 [MIT 声明](../internal/connector/feishu/persona/LICENSE)。指令解析、存储、确认和适配逻辑按本项目实现。

### 验证范围

本地模拟 CLI、HTTP 服务、SQLite 和 Agent 验证了指令去重、草稿、引用停止、账号切换、媒体读取、只读降级、回执缺失及重复确认。实际部署前仍需核实服务授权和账号绑定。实发须在明确获准的测试会话检查接收方显示的身份、话题、引用和代答标记。
