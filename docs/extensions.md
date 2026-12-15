# 使用 Persona 扩展

life-agent 直接读取 Persona 的 `persona-extension.json`。已有插件只要实现下表中的接口，就能保留原包和开发语言。宿主默认关闭，不扫描目录或自动安装插件。

## 先检查插件

在项目根目录运行下列命令。只有 `inspect` 可以在不启动插件的情况下查看清单。

```sh
bin/lifeagent extension inspect ../persona-extensions/extensions/larkx
```

- `declared_points` 与 `connector.capabilities` 来自清单。`supported_connector_capabilities` 是宿主与所选连接器支持的交集。多个连接器时，在目录之前加 `-connector ID`。
- `executable_available` 检查当前平台对应的包内可执行文件。源码包可能需要先构建。检查成功也不代表依赖、账号和权限已就绪。
- `requested_permissions` 是插件申请的权限。`requires_persona` 仅显示 Persona 构建号要求。life-agent 校验清单和协议版本，不模拟具体 Persona 构建版本。

**只运行已审核的本地插件。** 以下命令及启用配置会执行第三方程序。进程与 life-agent 拥有相同的系统权限，可读写文件或联网。独立数据目录、精简环境变量和空的 RPC 授权不能提供系统沙箱。不要把凭据放进配置或命令行。

对已经构建的 Go 插件包，可以检查状态和工具列表，再显式调用其中一个工具。

```sh
pkg=./extensions/feishu-sidebar
settings='{"hub_url":"https://demo.example.org"}'
bin/lifeagent extension check -settings "$settings" "$pkg"
bin/lifeagent extension tool -settings "$settings" "$pkg" feishu_sidebar_link '{"path":"/"}'
```

每条命令启动一个临时进程，退出时清理临时数据。只接受当前连接器列出的工具名和 JSON 对象参数。工具按 Persona 的只读约定调用，实际行为由插件代码决定。没有开放任意 RPC、网页执行入口或模型自动调用。

## 作为消息来源

在 `config.yaml` 顶层添加配置，替换为实际目录和连接器 ID 后重启。只登记已审核的归档插件。设置 managed 后可在页面启用。

```yaml
extensions:
  - enabled: false
    managed: true
    dir: ./extensions/example
    connector: example
    settings: {}
```

`dir` 相对配置文件解析。每个扩展 ID 只允许启用一次，选中的连接器须同时声明 `status` 和 `archive`。宿主将非敏感设置覆盖到清单默认值上，未实现完整 JSON Schema 表单校验。进程数据保存在 `<data_dir>/extensions/<扩展 ID>/<连接器 ID>`，消息与游标沿用现有 SQLite 存储。来源按扩展和连接器 ID 区分，同一来源不要混用多个账号。

首次回填标为已读，按页入库后保存游标。收到变更事件会合并刷新，也会定时轮询。进程断开后退避重试并从游标恢复。图片按需加载。停用后历史消息仍保留，插件不再启动。

LarkAgentX 升级时通过独立游标 `archive.content.v1` 分页检查插件保留的归档。只补齐同来源、同会话、同消息的图片引用和原先缺失的类型，保留原文、已读状态和工作流，不重新触发消息规则。旧飞书来源与新插件没有共用的媒体索引。

### 飞书内置表情与回应

支持内置表情的 LarkAgentX 在文字和富文本中以 `[表情:KEY]` 保留标识。Web 用对应的系统 emoji 显示，样式可能和飞书客户端不同。未映射的标识保留名称，单独发送的表情包继续走图片接口。

打开聊天时，消息页另行请求当前页的表情信息。宿主只对 LarkAgentX 声明的只读工具 `larkx_message_emotions` 传入本地同会话的消息 ID，每页最多 50 条。插件回传按顺序排列的标识和各类回应的数量。允许手动发送时还会请求本人已选的表情标识，不返回参与者名单。旧版 `[表情]` 仅在扩展仍保留该记录、能回读原消息且正文和占位数量一致时尝试恢复。没有可靠结果就保留原占位，不改写本地记录。

前台聊天每分钟刷新最新一页的回应，历史页在打开时加载。在「飞书内容」可以切换「消息下方的表情回应」。支持 `larkx_react` 的插件允许在消息下方直接添加或撤销本人的回应。仅本机已授权的手动发送会话可用，提交时复查账号、会话和目标消息，按请求去重，插件回读本人回应后确认。输入框笑脸只插入系统 emoji，普通消息和话题回复均需手动发送。

### 飞书历史消息

本机消息页先显示本地记录，再通过 LarkAgentX 0.4.32 引入的 `larkx_history` 读取当前聊天最近 50 个主时间线位置，补齐仅靠推送留下的空缺。向上滚到顶部或点击「加载更早消息」继续翻页。以飞书返回的 `before` 位置继续，零表示结束。一页不足 50 条也可能还有历史。历史缓存保留媒体引用，按消息 ID 去重，不改变会话摘要和未读数，不触发本人指令、分拣或工作流。断开连接或插件没有此工具时仍可翻阅本地记录。飞书未返回的已删除消息、无权查看的内容及话题内的独立回复不保证补齐。

## 页面管理

在运行服务的电脑上，用回环地址打开「消息 → 接入渠道」。管理请求仅接受直连本机的页面，拒绝代理转发和跨站请求。浏览器不能传入可执行路径、运行命令或任意 RPC。

- `enabled: true` 默认启动。`managed: true` 允许登记一个默认停用的插件。两项都关闭时不会加载。页面启停选择按来源写入 SQLite，优先于默认启动值。「停用飞书」会停止接收新消息并保留本地历史记录，重启服务后仍停用。点击「启用飞书」可恢复连接。「重新连接」会重启连接器并从原游标恢复。「退出飞书账号」会清除当前登录状态，下次需要重新登录。
- `editable_settings` 是允许在停用期间修改的非敏感配置键列表。只支持清单定义了有效默认值或已配置值的布尔和字符串枚举。页面保存值在下次启用时生效。未列出的字段不传给浏览器。
- `login_hosts` 默认为空。可为可信插件的 `device_code` 或 `qr` 登记经批准的精确 HTTPS 授权主机名。设备授权支持打开授权页和查看设备码。
- 应用专用的结构化二维码需要单独批准，默认关闭。登录与发送分别检查。仅对获准使用相应客户端登录、同步个人消息的账号使用。宿主不会替插件限制其在操作系统中的行为。
- 本机消息页选择待登录的飞书渠道后，消息区直接显示登录二维码。顶部「飞书扫码登录」和「接入渠道」里的「扫码登录」进入同一界面。已有本地记录时可选择查看历史。只有已启用登录且明确返回待登录的插件才展示入口。页面支持刷新、取消等待、查看已登录账号和退出。刷新后前一次的轮询标识失效。切换渠道或离开扫码界面会停止轮询，不能撤销已在手机上确认的登录。不同账号应使用独立数据目录。
- LarkAgentX 会把登录信息保存在本机。刷新网页、清理浏览器缓存、重新连接和宿主重启后可继续使用有效会话。临时断网由插件重试。飞书撤销登录或会话过期时需要重新扫码。「停用飞书」保留登录，「退出飞书账号」清除保存的会话。其他插件仍仅在宿主内存中保存登录。
- 登录信息用 AES-256-GCM 加密，密文位于数据目录的 `sessions/` 下，密钥位于系统用户配置目录的 `life-agent/session.key`。会话绑定数据目录、插件安装路径与连接器。路径或系统用户变化后需要重新扫码。请勿将密钥连同数据目录一起分享或打包。此机制无法隔离同一系统用户运行的恶意代码。
- 已连接的扩展会话可在「消息规则」开启「在此会话用 Codex 处理我的指令」，默认关闭。开启时绑定配置顺序中的第一个 Codex 预设，离线时不会自动换机器。之前指定过其他助手的会话保留原绑定，可关闭后重新开启。本人发送的 `/ai` 和 `/agent` 用法相同，指令对会话成员可见。仅对新收到的本人文字指令生成待确认工作流。扩展依赖受信任的插件正确标注 `mine` 和发送者。历史回填、重复投递和他人指令不会创建任务。执行需确认，生成的草稿须由用户另行确认才能发到已授权会话。此功能使用消息归档，未调用 Persona 的 `channel.receive`。
- 飞书消息源为 `extension:larkx:larkx`，页面归类到飞书。旧来源 `feishu` 已从消息页移除，本地记录保留。任务工具与插件的连接状态互相独立。`larkx` 返回应用专用 `qr` 提示，已用原版插件的离线后端测试。在未登录状态不会拉取真实消息。

## 确认发送文字

本机 Web 消息页默认允许在已登录的 LarkAgentX 会话中手动发送文字。插件必须声明 `outbound_send`。省略 `outbound_bindings` 时，打开会话才向插件检查该会话的本人发送选项。浏览器收到选项指纹和当前会话的话题回复能力。按 Enter 或点击「发送」直接提交，不再弹窗确认。Shift+Enter 换行。服务端用实际正文重新核对，账号、会话、类型或选项发生变化时停止发送。这个入口不授予自动任务或工作流发送权限。其他扩展默认只读。

当 LarkAgentX 同时声明 `inbox` 时，默认手动发送模式会在可发送的私聊和群聊中显示「回复」。点选原消息后，输入框上方展示原消息摘要。按 Esc 或点叉取消，保留草稿。提交时，宿主校验原消息属于当前会话，复核账号和正文，使用 `connector.inbox.reply` 回复到话题。已在话题中的消息由插件定位到原话题。主聊天流里的行内引用尚未接入，回复失败不会改发普通消息。

显式设置 `outbound_bindings: {}` 可保持只读。需要限定会话时，为已获授权的连接器配置 `outbound_bindings`，键为已存在的原生会话 ID，值为服务方批准的 `option_key`。要求插件将这个选项绑定到本人账号、目标会话和会话类型。没有获批的选项、账号未登录或插件未声明 `outbound_send` 时不要配置。宿主配置无法授予平台权限。

显式绑定的会话在同步后通过只读的 `connector.outbound.prepare` 核对配置，页面只对通过核对的会话启用发送。用户提交消息时，宿主重新检查在线状态和本次正文的发送选项。拒绝目标重定向、重复选项、身份变化和不可用的选项。显式绑定只支持普通文字。

请求需要 `Idempotency-Key`。宿主把会话和请求键绑定到正文和原消息。普通发送使用稳定的 `request_key`，仅接受带消息引用的 `sent` 或 `already_delivered` 回执。话题回复使用稳定的 `client_id`，LarkAgentX 成功时返回空对象。消息记录随归档同步显示。结果不明时保留请求键，先核对原会话，不自动重发。重启后保留归档游标、消息和请求结果。账号授权的有效期另见上面的页面管理说明。

## 两个宿主如何共用飞书插件

[LarkAgentX 0.4.33 提案](https://github.com/nwverse/persona-extensions/pull/2009) 在原有连接器上增加了 Persona 的 `contributes.messaging`。插件负责会话、历史、图片、表情、回复与附件，界面和交互由两个宿主各自实现。使用该版本的 Persona 可在设置里开启「消息」，选择飞书源。插件复用同一宿主中的连接器登录，每个账号需要独立数据目录。Persona 接口支持主聊天内引用，未提供远端未读数、已读回执和话题内独立回复列表。

life-agent 继续用现有连接器处理扫码、同步、历史、话题回复和表情回应，通过插件的消息接口读取可选表情、发送附件。鼠标移入气泡后，收到的消息在右侧显示操作条，自己发的在左侧显示。空间不足时收起快捷表情，仍可通过笑脸选择回应。触屏或极窄窗口可点气泡旁的省略号展开操作。可用的 Agent 会提供起草与总结入口，确认后才创建任务。点击输入框上方的回复摘要可定位原消息。未读分隔依据进入会话时的本地记录。大图浏览支持缩放、下载和左右切换，未展开的图片不加入浏览列表。

附件仅在本机手动发送通过预检、插件提供附件能力并且当前没有引用回复时可选。单张图片最多 10 MiB，单个文件最多 30 MiB。选取后核对目标、文件名和大小，确认才单独发送，保留输入框文字。宿主提交前复查账号指纹与目标，插件按客户端请求标识去重。回执不明时先在飞书核对。旧插件继续支持原有能力，隐藏附件入口。

## 宿主分工和兼容范围

[Persona 进程协议](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extensions.md#L6253-L6287) 定义双向请求、响应和事件。[扩展清单](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/docs/reference.md) 把连接器、助手、会话通道和界面分开声明。宿主在握手中通过 `active` 选择实际启用的项目，通过 `granted` 传递授权。

| 接口 | life-agent 当前行为 |
| --- | --- |
| 清单 v1、进程协议 1 | 支持包内程序路径或平台映射及参数，标准输入输出每行一个 JSON 对象。依次调用 `manifest`、`initialize`、`ping`，校验身份和协议。 |
| `connectors` v2 子集 | 只激活一个连接器。支持 `connector.status`、`connector.changed`、`connector.archive.changes` 与图片 `connector.archive.media`。只接受当前连接器来源。 |
| 连接器工具 | 本地命令行支持 `connector.tools.list` 和 `connector.tools.call`。只有工具的插件可单独调用，无需配置成消息渠道。 |
| 授权和写入 | `granted` 为空。按配置支持设备授权、退出和当前连接器的会话存取。拒绝其他反向调用。通过 `connector.outbound.prepare` 预检，仅对已确认的目标调用 `connector.outbound.send` 或本机手动话题回复 `connector.inbox.reply`，不开放通用写操作。 |
| `messaging` 子集 | 仅为声明同名消息源的 LarkAgentX 提供私有 Unix socket，限定表情目录与附件接口，不开放通用 HTTP 转发。 |
| 其他扩展点 | 暂未启用 `assistant`、`channel`、`ui`，不支持远程 socket 或自定义运行环境。 |

[原版 larkx](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/persona-extension.json) 同时声明了 `connectors`、`assistant` 和 `channel`。消息归档、助手提示与会话指令属于不同接口。支持归档不意味着已接通飞书本人账号或 `/agent` 回复。已有的 [Messaging v1 服务适配器](feishu-personal.md) 是另一条独立接入路径。

## 复验和维护

```sh
go test ./internal/extension
scripts/test-persona-extensions.sh ../persona-extensions
```

第二条命令需要可信的上游仓库、兼容的 Go 工具链和 Python 3。在临时目录构建原版 `feishu-sidebar`，验证生成链接，再使用原版 `larkx` 的 fixture 后端与模拟凭据，验证事件、归档、重复同步和 PNG。还会在独立目录运行原版插件的收发协议和本地回声后端，验证私聊、群聊、只读会话、重复提交、未知回执和重启恢复。该后端禁用网络，测试不登录真实账号、不给真实会话发送消息。验证版本为 `persona-extensions@acf0ea37`。

使用已构建的二进制运行 `python3 scripts/test-larkx-messages.py bin/lifeagent ../persona-extensions/extensions/larkx --preview 7790`，可打开本机 7790 端口的消息页试用离线收发。附加 `--qr` 参数可模拟扫码确认。非预览模式下还会测试强制终止、断网恢复、登录过期、重新扫码以及退出后的重启。演示二维码不能用于真实登录。只输入测试数据。测试数据放在临时目录，正常退出后清除。

宿主代码在 `internal/extension/`。Persona 的生产宿主位于其 Go `internal` 目录，SDK 的传输实现未导出。这里沿用 [SDK 的 RPC 实现](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/sdk/go/ext/rpc.go) 和所需的 wire 字段，保留 MIT 许可。升级时对照源码头中的版本更新并复跑上述验证。新增能力先核对上游扩展点和授权约定，再映射到现有应用接口。
