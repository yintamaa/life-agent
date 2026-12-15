import { ChevronDown } from "lucide-react";
import { PLATFORM, PlatformMark, STATE_LABEL } from "../platform";
import type { Platform, Source } from "../types";

// Only include connectors registered by the hub. The scope describes what
// can be connected, independently of the permissions of a specific account.
const channels: { platform: Platform; scope: string; setup: string }[] = [
  { platform: "feishu", scope: "LarkAgentX · 扫码登录，私聊和群聊可发送文字",
    setup: "在 extensions 中登记已获准的 Persona larkx 插件并开启 structured_qr。启动后，在消息页选择飞书扫码登录。" },
  { platform: "wechat", scope: "本地聊天记录 · 只读",
    setup: "需要已获授权的明文数据库副本。启用 wechat.enabled，设置 wechat.db_dir 和 wechat.self_wxid。不能直接用微信扫码接入。" },
  { platform: "qq", scope: "OneBot v11 · 私聊和群聊",
    setup: "需要独立的 OneBot v11 服务。启用 qq.enabled，填写 qq.ws_url 和 qq.access_token。使用第三方服务有账号风险。" },
  { platform: "wecom", scope: "智能机器人 · 私聊和群内提及",
    setup: "创建长连接模式的智能机器人，设置环境变量 WECOM_BOT_ID 和 WECOM_BOT_SECRET，启用 wecom.enabled。" },
  { platform: "dingtalk", scope: "Stream 机器人 · 限时回复",
    setup: "开启应用机器人的 Stream 模式，设置环境变量 DINGTALK_CLIENT_ID 和 DINGTALK_CLIENT_SECRET，启用 dingtalk.enabled。只能在会话有效期内回复。" },
  { platform: "imessage", scope: "Mac 信息 · 纯文本只读",
    setup: "在 Mac 上启用 imessage.enabled。服务需要有权读取“信息”的 chat.db，也可以用 imessage.path 指定可读副本。" },
  { platform: "mail", scope: "IMAP · 支持多个邮箱，只读",
    setup: "在 mail 列表中为每个邮箱填写 id、host 和 username。通过 password_env 指定保存授权码的环境变量，或使用 password_cmd。" },
  { platform: "telegram", scope: "专用机器人 · 聊天和频道消息",
    setup: "启用 telegram.enabled，设置环境变量 TELEGRAM_BOT_TOKEN。机器人使用长轮询，不能与 webhook 或其他轮询程序共用。" },
  { platform: "slack", scope: "指定频道和私聊 · 可选线程同步",
    setup: "启用 slack.enabled，设置环境变量 SLACK_TOKEN。在 slack.channels 中列出有权读取的会话 ID 和名称。可用 slack.thread_limit 设置线程数量。" },
  { platform: "discord", scope: "机器人可见的频道、活跃话题和发给机器人的私信",
    setup: "启用 discord.enabled，设置环境变量 DISCORD_BOT_TOKEN。需授予机器人读取消息正文和历史记录的权限。回复还需启用 discord.send 和相应发言权限。不读取个人账号的好友私信。" },
  { platform: "sms", scope: "Android 手机短信 · 只读",
    setup: "启用 device.enabled，在 Android 采集端连接服务并允许读取短信。" },
  { platform: "notification", scope: "Android 应用通知摘要 · 只读",
    setup: "启用 device.enabled，在 Android 采集端授权通知访问并选择应用。可用 device.im_apps 按应用分组。消息可能被截断，无法补拉聊天记录。" },
];

export function ConfiguredSource({ source }: { source: Source }) {
  return <section className="connection-card">
    <div className="channel-guide-status">
      <PlatformMark platform={source.platform} size={22} />
      <strong>{source.name}</strong>
      <span className="task-pill">{STATE_LABEL[source.state]}</span>
    </div>
    <p className="handoff-hint">{source.send_blocked || (source.can_send ? "可在有权限的会话中发送消息" : "只读")}
      {" · 在 config.yaml 中管理"}</p>
    {source.state === "error" && source.error && <p className="notice">{source.error}</p>}
  </section>;
}

export function ChannelCatalog({ configured }: { configured: Source[] }) {
  const available = channels.filter(({ platform }) => !configured.some((s) => s.platform === platform));
  if (!available.length) return null;
  return <section className="channel-catalog" aria-label="可接入渠道">
    <h3>可接入渠道 <span>{available.length}</span></h3>
    <p className="handoff-hint">展开查看接入步骤。参照 config.example.yaml 修改 config.yaml 后重启服务。机器人只能读取它有权限看到的消息，发送需单独开启。</p>
    {available.map(({ platform, scope, setup }) => (
      <details key={platform}>
        <summary>
          <PlatformMark platform={platform} size={23} />
          <span><strong>{PLATFORM[platform].label}</strong><small>{scope}</small></span>
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <p>{setup}</p>
      </details>
    ))}
  </section>;
}
