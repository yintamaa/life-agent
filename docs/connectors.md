# 渠道接入说明

> 本文记录已实现的适配器和调试前提。当前没有开放的新渠道，逐项证据见[验证范围](#多渠道收件箱与验证范围)。

每个连接器只负责“把消息搬进来 / 把回复发出去”，实现 `pkg/channel` 的 `Connector`。按需实现 `Sender`、`Replier` 或 `KeyedSender`。平台适配放在 `internal/connector/` 或已有渠道插件，宿主通过 `channel.Sink` 接收数据和保存游标。

---

## 引用回复、图片和视频

QQ、Discord 的发送开关分别为 `qq.send`、`discord.send`，修改后重启 hub。支持引用的会话可点消息旁的回复箭头。Discord 以 Bot 身份发送，QQ 需要 OneBot 支持消息段。

图片可点击放大，支持 PNG、JPEG、GIF、WebP，单张最多 12 MiB。hub 按需读取，不向浏览器返回平台凭据、资源键或临时地址。QQ 需要 `get_msg` 返回支持的 HTTPS 图片地址，Discord 需要 Bot 能读取原消息。

## 飞书

消息页使用 Persona 的 `larkx` 扩展，显示为「飞书（LarkAgentX）」。在「消息 → 渠道管理」查看实际连接状态。之前用过飞书时，参照[找回飞书](extensions.md#找回飞书)核对原工作台与归档。[插件管理说明](extensions.md#页面管理)列出了启停和授权能力。插件启动成功后还需要账号登录。宿主支持标准设备授权和单独批准的扫码登录。登录后本机 Web 消息页默认检查当前会话能否以本人身份发送文字。登录信息在本机加密保存，服务重启后自动恢复有效会话。点击消息旁的「回复」可以在该消息的话题中回复，按 Esc 可取消。离线已验证归档、图片读取、[文字收发和话题回复](extensions.md#确认发送文字)。已验证真实账号登录和消息同步，真实发送尚未验证。

在聊天窗口右上角打开「飞书内容」，也可以在「渠道管理 → 飞书（LarkAgentX）→ 飞书内容」勾选图片、富文本配图、表情包、消息下方的表情回应、展开卡片正文和可点击链接。默认全部勾选，偏好保存在当前浏览器，修改后立即生效。关闭自动显示图片后仍可点开单张。卡片可展开标题、正文、字段、加粗文字与普通网页链接。回调按钮不会执行，只有标题的消息会提示正文不可用。旧版截断数据会尽量显示完整字段。当前插件归档只提供图片类资源引用，不能播放视频或语音，也不能下载文件。

旧 `feishu` 来源已从消息页移除。收件箱、搜索、未读与告警统计、增量同步和旧链接不再返回它的会话。原始记录仍保留在本地数据库中，供原有任务引用。新扩展使用独立的来源 ID、会话和游标，不按会话名合并历史。旧配置中的 `feishu.enabled` 单独打开不会启动消息连接器。已有获准的独立 Messaging v1 服务可显式配置 `feishu.personal`，详见[接入限制](feishu-personal.md)。

任务执行环境可按授权继续使用 `lark-cli`。消息模块不调用它，也不读取、刷新或注销其登录态。

> ⚠️ **合规**：如果是公司租户，把公司聊天记录同步到个人设备或服务器上存储，可能违反公司的数据安全规范。请先确认公司政策再启用；数据库默认只在本机 `data/` 下。

---

## 微信（只读）

**方式**：读取微信 4.x 本地数据库的**已解密副本**（`session.db` / `contact.db` / `message_N.db`）。本连接器**不做**取密钥和解密，只读普通 SQLite：

```yaml
wechat:
  enabled: true
  db_dir: /Users/you/wechat-decrypted/db_storage
  self_wxid: wxid_xxx
```

只使用本人有权处理的现成明文副本。没有副本时保持关闭，保留系统安全保护和官方客户端更新。工作台不会操作微信、提取登录凭据、绕过加密或替用户发送。轮询仅读取副本中的变化，副本不更新就没有新消息。[微信安全中心公告转述](https://xinwen.bjd.com.cn/content/s6b114699e4b0e42f8f03ae0e.html)列出了模拟操作、自动化脚本和私自构造协议的风险。

**本地解析范围**：文本、图片、语音、视频、表情、文件、链接、小程序、引用回复、聊天记录、红包/转账、系统消息；群成员显示名取“你的备注 > 群昵称 > 微信昵称”。

---

## QQ

**方式**：连接器依赖 OneBot v11 正向 WebSocket，订阅私聊、群聊、自己发出的消息。[NapCatQQ](https://github.com/NapNeko/NapCatQQ) 是一种第三方实现。单独打开官方 QQ 客户端不会自动给本项目提供这个接口。

**账号风险**：[腾讯 QQ 软件许可及服务协议第 8.2、8.3 节](https://private-70457.njc.vod.tencent-cloud.com/902a63d1-8683-11f0-b83f-f69ce6aefb15#page=1) 限制未经授权通过第三方软件读取信息，违规处理包括封号。`send: false` 只关闭本项目的发送功能，不能消除接入风险。默认关闭 QQ 连接器。若只希望与机器人对话，可考虑[腾讯官方 QQ 机器人](https://github.com/tencent-connect/openclaw-qqbot/blob/main/README.zh.md)，需要另写适配器，不能直接替代个人收件箱。

```yaml
qq:
  enabled: true
  ws_url: ws://127.0.0.1:3001
  access_token: "与 NapCat 配置一致"
  send: false
```

**必须知道的取舍**：

- **登录状态**：额外启动桌面端登录可能影响现有客户端，具体行为取决于版本与账号。
- **没有历史回填**：OneBot 只推实时消息，hub 停机期间的 QQ 消息会缺失。对个人号有风险顾虑时，保持连接器关闭。

---

## Discord

使用 Bot 账号通过 Gateway 实时接收消息。启动时分别读取可访问的频道、活跃话题，以及连接就绪事件中列出的机器人私信，按游标补拉历史。已归档话题和未列出的旧私信不保证回填。发送和引用回复都需要开启 `discord.send`，机器人还须具备对应的发言权限。

**为什么不用个人账号**：用户 token 自动化（selfbot）违反 Discord 服务条款，会被封号，所以不做。因此：
- 能拿到：Bot 所在服务器里、Bot 有权限的频道和话题（**包括历史消息**），以及别人发给 Bot 的私信。
- 拿不到：你个人号和朋友之间的私信。以后可以导入 Discord 官方的"数据包导出"（设置 → 数据与隐私 → 请求我的数据），离线补全。

**配置步骤**：
1. 在 [Developer Portal](https://discord.com/developers/applications) 新建应用 → Bot → Reset Token，把 token 放进环境变量（如 `DISCORD_BOT_TOKEN`）。
2. 同一页面开启 **MESSAGE CONTENT INTENT**。不开的话，收到的消息正文是空的。
3. OAuth2 → URL Generator：scope 选 `bot`，权限勾选 View Channels、Read Message History；需要回复时再勾选 Send Messages。用生成的链接把 Bot 拉进你的服务器。
4. 在 Discord 设置里打开开发者模式，右键自己的头像 → 复制用户 ID，填到 `self_user_id`。这样你自己发的消息算"我"，@你的消息进「@我」。

```yaml
discord:
  enabled: true
  token_env: DISCORD_BOT_TOKEN
  self_user_id: "123456789012345678"
  guilds: []        # 可选：只同步这些服务器
  send: false
```

**其它说明**：
- 首次接入回填的历史视为已读。
- `@everyone` / `@here` 默认不算 @我，可以用 `triage.mention_all` 打开。
- 机器人发的告警卡片（embed）会参与告警识别，比如家里 NAS 的通知。

## 邮件（任意多个）

每个账号是一个独立的 source（`mail:<id>`），状态栏里各自显示。按 References / In-Reply-To 归并成线程，一个线程就是一个会话。同步时用只读 SELECT 加 `BODY.PEEK`，**不会把服务器上的邮件标成已读**；服务器上已读（`\Seen`）的邮件也不计未读。

密码三选一，推荐钥匙串：

```bash
security add-generic-password -s life-agent-gmail -a you@gmail.com -w '应用专用密码'
```
```yaml
mail:
  - id: gmail
    name: 个人 Gmail
    host: imap.gmail.com
    username: you@gmail.com
    password_cmd: security find-generic-password -w -s life-agent-gmail
```

| 邮箱 | host | 说明 |
|---|---|---|
| Gmail | imap.gmail.com | 开两步验证后生成“应用专用密码” |
| QQ 邮箱 | imap.qq.com | 设置里开启 IMAP，使用“授权码” |
| 163 / 126 | imap.163.com / imap.126.com | 授权码；已自动发送 IMAP ID，避免 Unsafe Login |
| 腾讯企业邮 | imap.exmail.qq.com | 客户端专用密码 |
| Outlook / Microsoft 365 | outlook.office365.com | 微软已关闭基本认证，需要 OAuth2，**暂不支持**（TODO） |
| 飞书邮箱 | 见飞书邮箱设置 | 开启 IMAP 后使用专用密码 |

默认 `mail_needs_attention: false`：普通邮件计未读，但不进“需要看”，除非是 VIP 发送者。

---

---

## Telegram Bot

启用 `telegram.enabled`，在 hub 进程环境设置 `TELEGRAM_BOT_TOKEN`，变量名可由 `telegram.token_env` 指定。需要本人消息标识可填数字 `self_user_id`，识别群内提及可填个人 `username`。启用 `telegram.send` 后以 Bot 身份发送文字和引用，收到的单张照片支持按需预览。

使用独立 Bot。连接器用 [getUpdates](https://core.telegram.org/bots/api#getupdates) 长轮询收取消息和频道帖子，入库成功才推进游标。请勿与 webhook、其他轮询程序共用。只能收 Bot 有权看到的消息，不能读取个人账号的聊天历史。暂未同步编辑、撤回及论坛话题结构。

## Slack

配置 `SLACK_TOKEN` 和下面的参数。把示例键换成实际会话 ID。授权需要对应会话类型的历史读取权限，发送还需 `chat:write`。使用哪种身份取决于 token。

```yaml
slack:
  enabled: true
  token_env: SLACK_TOKEN
  self_user_id: ""      # 可选，用于识别本人和直接提及
  channels:
    CHANNEL_ID: 项目讨论
    DIRECT_ID: 私聊
  interval: 1m
  thread_limit: 0
  send: false
```

[主时间线](https://docs.slack.dev/reference/methods/conversations.history/)首次取最近一页并标为已读，之后分页补拉增量。翻页进度单独保存，限流或重启后从未完成的页继续。遇到 HTTP 429 时按服务端提供的等待时间和本地退避时间中较长的一项延迟轮询，不自动重发消息。点击引用时使用 [线程回复](https://docs.slack.dev/reference/methods/chat.postMessage/)。历史会话从清单移除后仍可看，服务端拒绝继续发送。

可选开启 [线程同步](https://docs.slack.dev/reference/methods/conversations.replies/)。`thread_limit` 为 0 时关闭，1 至 50 表示每个指定会话跟踪的近期主消息数。候选来自本地最新 500 条消息。在主时间线轮询后，整个账号每轮额外检查一个讨论串，每次最多请求 15 项，按时间继续拉取。初次跟踪该会话前的回复按已读回填。消息页在回复上方显示已加载的原消息摘要。旧线程离开观察范围后将停止更新。授权不足或限流会在渠道状态中提示。

## 企业微信和钉钉

两者都用向外发起的 WebSocket 连接，不需要公开 hub。只接收机器人获准看到的消息，不能同步整个员工收件箱。文字以外的内容可能只显示占位，不补拉离线历史。仅在用户提交回复后尝试发送。

- [企业微信智能机器人](https://github.com/WecomTeam/aibot-node-sdk) 选择长连接模式，配置环境变量 `WECOM_BOT_ID` 和 `WECOM_BOT_SECRET`，启用 `wecom.enabled`。单聊按发送人、群聊按群 ID 分开。打开 `wecom.send` 后使用机器人主动发送 Markdown 消息，等待平台回执。显示发送人 ID，暂不查通讯录。
- [钉钉 Stream 机器人](https://github.com/open-dingtalk/dingtalk-stream-sdk-go) 启用 Stream 消息接收，设置 `DINGTALK_CLIENT_ID` 和 `DINGTALK_CLIENT_SECRET`，启用 `dingtalk.enabled`。打开 `dingtalk.send` 后只在回调给出的会话有效期内允许文字回复。临时地址只缓存在内存，重启后需要收到新消息才能继续回复。

## iMessage 与手机通知

Mac 上启用 `imessage.enabled`。默认只读 `~/Library/Messages/chat.db`，也可以用 `imessage.path` 指向自备副本。需要运行 hub 的进程有读取权限。首次导入最近 500 个行号范围内的消息并标为已读，之后按行号增量同步。只导入明文 text，无法读取的富文本和附件显示占位，暂不支持发送。默认每 15 秒同步一次。

Android 上可手动选择 WhatsApp 等 App 的通知，再用 `device.im_apps` 把这些通知分别列成只读渠道。见 [Android 说明](android.md)。通知标题不保证能唯一标识会话。

## 多渠道收件箱与验证范围

「消息 → 渠道管理」只把已登记的插件（含已停用）和已配置的内置来源计入连接数。只剩本地历史的渠道有独立查看入口。未配置飞书时显示恢复说明，不会登记或启动插件。工作台当前没有通过完整验收的新接入推荐。下文和各节记录开发与调试方式，[分平台验证记录](guide.md#渠道)列出缺口。

新增接入推荐前，在任务上下文逐项记录平台、版本、实际使用的账号类型、入口和脱敏结果。只读渠道需在获准的真实设备或账号产生新消息，从正式消息页查看、搜索、重连并核对历史无重复。双向渠道还要在获准的测试会话发送、核对对端实际收到、回复并继续对话，验证发送失败时能保留草稿且不会重复投递。声明支持的话题、引用、媒体或权限边界也要单独走查。登录成功、连接正常、发送开关、模拟服务和本地回执都不能单独作为通过依据。

多个来源的会话按时间混排，点击渠道可叠加或取消选择。未读数字统计会话数，告警仍有独立视图。停用的历史来源保持只读，发送目标由服务端按来源和会话再次核对。

在目标会话点「消息规则」可将新来信关联到工作流。默认没有规则。命中后需要确认才能运行，起草回复后也需人工确认。QQ、Discord、Telegram 和 Slack 支持引用触发消息，仍须开启对应发送权限。飞书插件的话题回复仅供本机 Web 手动使用，不会自动启用工作流回复。[设置和限制](design-agents.md#310-消息规则与确认回复)。

这些新渠道使用独立配置段，默认关闭。一个配置段只对应一个账号或机器人。同一数据库内不要直接把配置换成另一个账号，以免复用会话标识和游标。新增渠道已使用本地模拟 API、长连接帧或测试数据库验证，真实账号、授权、平台限流以及真机消息格式待验证。
