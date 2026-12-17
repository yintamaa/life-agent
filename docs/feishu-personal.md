# 飞书个人会话里的 AI 助手

2026-12-14 · [TASK-020](../tasks/context/TASK-020.md) 已实现本人指令和可选 Messaging v1 适配器。模拟服务验证通过，未接入真实个人网关，未实测本人发送。

## 目标和前提

在普通私聊或群话题中，自己引用一条消息，输入 `/ai 帮我总结问题`。小刺只处理这次请求，结果先落在本地草稿。确认后以本人身份回复到原处，标明 AI 代答。飞书里的这条指令本身对会话成员可见。

消息通过 Persona 扩展接入，当前仅验证了离线同步。任务仍可独立调用 `lark-cli`，其登录态和权限不用于消息页。

## Persona 公开的飞书个人账号扩展

2026-12-14 补核 [larkx 清单](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/persona-extension.json#L1-L77)。公开扩展仓库中的 `extensions/larkx`（清单版本 0.4.28）通过独立的 LarkAgentX 客户端使用本人身份。它声明 `connectors`、`assistant` 和 `channel`，没有声明 `messaging`。本项目提交 `7bd712b` 里的 Messaging v1 客户端不能直接运行这个扩展，也不能通过替换来源名称实现兼容。

- [本人指令](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/src/larkx_persona/connector.py#L488-L536)识别可配置前缀（默认 `/agent`）、自定义命令和本人真正 @ 自己的消息。[原消息回复](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/src/larkx_persona/connector.py#L755-L777)核对账号和请求并标注 AI 代答。
- [上游依赖和限制](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/README.md#L3-L11)说明它使用非官方 Web 协议。扩展源码公开，底层库由独立仓库提供。扩展文档注明底层库未附许可证。使用企业账号前需核实适用政策。
- [媒体解析](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/src/larkx_persona/real.py#L485-L493)会给图片保留资源键，视频仅保留种类和名称。[话题媒体](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/src/larkx_persona/connector.py#L2007-L2014)只为带键的资源生成读取引用。不能据此认定插件支持视频播放。

## Persona 主仓库记录的另一条网关路径

按公开仓库版本 `d8de80f70` 核对。私有插件的当前实现和本租户的适用性均未验证。

- [迁移记录](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/plans/plan-extensions.md#L83-L104) 将 Lark Gateway 描述为以用户身份登录的非官方第三方 Web 客户端。私有进程扩展接入网关，负责消息、收件箱、事件、工具和写入审批。宿主按扩展声明展示能力。安装扩展本身不会带来企业授权。
- [个人指令](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/lark-agent.md#L7-L48) 默认是 `/agent`，前缀可配置，也支持自己真正 @ 自己。只认本人发出的实时消息，排除撤回、过期、重放和代答回流。扩展收集引用及话题上下文，交给 Agent，以本人名义回到原消息并标注 AI 代答。同一话题可续聊，也支持[停止](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/lark-agent.md#L76-L85)。[机器人群内派活](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/bots.md#L552-L559) 是另一条路径。
- [Messaging 协议](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extension-messaging.md#L145-L161) 定义账号、会话、消息和发送回执。[变更事件](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extension-messaging.md#L285-L300) 用于刷新界面。该协议是 Persona 的应用接口，不能假定底层网关实现同一路由。Persona [要求本人设备执行界面写入](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/server/internal/extmgr/messaging_write_gate.go#L10-L17)，Agent 的发送另走连接器审批。

## life-agent 用法

[配置示例](../config.example.yaml)中的两个选项彼此独立，默认均关闭。修改本地配置后重启 hub。

### 在已连接的扩展上使用本人指令

在「消息规则 → 本人指令」按会话选择 Agent，支持 `/ai` 和 `/agent`。首次回填不会触发任务。新收到的本人文字指令会进入待确认工作流，须核对后才能执行。插件来源的结果可复制为草稿，不会自动回复。当前宿主尚未接通 larkx 自定义扫码，详见[插件管理说明](extensions.md#页面管理)。

### 接入获准的 Messaging v1 服务

只有已获准使用且提供 Persona Messaging v1 的服务才适用。部署方需核实该服务是否允许外部客户端及账号写入。Persona 的设备写入限制仍然生效。当前适配器不提供登录、配对、原始 Lark Gateway 协议或私有扩展。

- 在 `feishu.personal` 设置服务根地址 `endpoint`、固定的 `account` 和 `user_id`。根地址要求 HTTPS 或本机回环地址。由运行环境提供此服务专用的 `LIFEAGENT_FEISHU_PERSONAL_TOKEN`。hub 启动时读取并从子进程环境移除，不将其写入配置、数据库或网页。
- [适配器](../internal/connector/feishu/personal.go)读取 `/api/v1/messaging` 中的 `lark` 来源，校验状态和本人账号。每轮按 `chat_limit` 查会话，首次取每个会话最近一页（最多 100 条），后续按位置翻页。仅覆盖服务会话列表和消息页提供的消息，尚未单独遍历话题回复或接入事件推送。私密、已撤回、无时间的消息不入库。图片和视频按账号、原消息及相对媒体路径读取，视频临时文件上限 512 MiB。
- 该来源有独立的账号和会话命名空间。[CLI 和扩展使用不同标识](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/feishu.md#L61-L64)。服务地址、账号、用户共同决定来源，旧消息保留只读，历史媒体需恢复原来源才能读取。切换时应重新配置指令和发送会话列表。
- [发送](../internal/connector/feishu/personal_io.go)同时要求 `feishu.send`、`personal.send_chats` 中的原始会话 ID 和服务明确声明的 `send` 能力。发送前再核对身份，带上 `expect_user`，引用时检查原消息，话题群按话题回复。服务必须执行账号约束及 [client_id 去重](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extension-messaging.md#L191-L192)。同一输入框请求的正文和引用通过摘要校验，工作流按运行 ID 绑定唯一发送。回执不明时不自动重发。
- 复用了 [Persona 公开 SDK](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/sdk/go/wire/wire_gen.go) 中需要的消息类型，保留了 [MIT 声明](../internal/connector/feishu/persona/LICENSE)。指令解析、存储、确认和适配逻辑按本项目实现。

### 验证范围

本地模拟 HTTP 服务、SQLite 和 Agent 验证了指令去重、草稿、引用停止、账号切换、媒体读取、只读降级、回执缺失及重复确认。实际部署前仍需核实服务授权和账号绑定。实发须在明确获准的测试会话检查接收方显示的身份、话题、引用和代答标记。
