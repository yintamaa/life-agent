import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PLATFORM, PlatformMark, STATE_LABEL } from "../platform";
import type { Platform, Source } from "../types";

const channels: { platform: Platform; scope: string; setup: string }[] = [
  { platform: "feishu", scope: "本人会话 · 文字、引用和图片", setup: "用 lark-cli 登录并授权，启用 feishu.enabled。以本人发送还需发送权限和 feishu.send。" },
  { platform: "wechat", scope: "个人会话 · 只读", setup: "启用 wechat.enabled，配置已解密的本地库副本 db_dir 和 self_wxid。" },
  { platform: "qq", scope: "OneBot 私聊和群聊 · 文字、引用和图片", setup: "配置 qq.ws_url 和 access_token，启用 qq.enabled。需自行提供 OneBot v11 服务，第三方接入有账号风险。" },
  { platform: "wecom", scope: "智能机器人 · 单聊、群内提及和手动发送", setup: "启用 wecom.enabled，在 hub 环境中设置 WECOM_BOT_ID 和 WECOM_BOT_SECRET，选择智能机器人长连接模式。" },
  { platform: "dingtalk", scope: "Stream 机器人 · 在有效期内回复", setup: "启用 dingtalk.enabled，设置 DINGTALK_CLIENT_ID 和 DINGTALK_CLIENT_SECRET。机器人需开启 Stream 模式。" },
  { platform: "telegram", scope: "专用 Bot · 文字、引用和图片", setup: "启用 telegram.enabled，设置 TELEGRAM_BOT_TOKEN。使用独立的长轮询 Bot，不能同时使用 webhook。" },
  { platform: "slack", scope: "指定频道和私聊 · 文字和线程回复", setup: "启用 slack.enabled，设置 SLACK_TOKEN，在 slack.channels 中逐个列出会话 ID 和名称。可设置 slack.thread_limit 轮询近期线程。" },
  { platform: "discord", scope: "Bot 可见的频道、话题和私信", setup: "启用 discord.enabled，设置 DISCORD_BOT_TOKEN，给 Bot 开启读取消息正文和历史的权限。" },
  { platform: "imessage", scope: "Mac 信息数据库 · 纯文本只读", setup: "在 Mac 上启用 imessage.enabled，允许 hub 读取 Messages 的 chat.db。" },
  { platform: "mail", scope: "多账号 IMAP · 只读", setup: "在 mail 列表中填写独立账号标识和 IMAP 参数，通过环境变量或密码命令提供授权码。" },
  { platform: "sms", scope: "Android 短信 · 只读", setup: "启用 device.enabled，在 Android 采集端连接 hub 并授权短信读取。" },
  { platform: "notification", scope: "WhatsApp 等应用的 Android 通知摘要 · 只读", setup: "手机上选择允许采集的应用。在 device.im_apps 中配置包名和名称，即可按应用分别筛选。通知可能被截断。" },
];

export function ChannelGuide({ sources }: { sources: Source[] }) {
  const [opened, setOpened] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (opened) dialog.current?.showModal();
  }, [opened]);
  return <>
    <button className="btn btn-ghost channel-guide-button" onClick={() => setOpened(true)} aria-label="接入渠道" title="接入渠道"><Plus size={15} />接入渠道</button>
    {opened && <dialog className="modal handoff template-editor" ref={dialog} aria-label="接入渠道" onClose={() => setOpened(false)}>
      <div className="handoff-head">接入渠道<button className="handoff-x" aria-label="关闭" onClick={() => dialog.current?.close()}><X size={16} /></button></div>
      <div className="handoff-body channel-guide">
        <p className="handoff-hint">在 hub 的 config.yaml 中配置并重启服务。发送需单独打开相应的 send 开关。机器人只能看到发给它或授权给它的消息。</p>
        {channels.map(({ platform, scope, setup }) => {
          const matches = sources.filter((s) => s.platform === platform && s.state !== "disabled");
          return <details key={platform}>
            <summary>
              <PlatformMark platform={platform} size={20} />
              <span><strong>{PLATFORM[platform].label}</strong><small>{scope}</small></span>
              <span className="task-pill">{matches.length ? `已配置 ${matches.length}` : "未配置"}</span>
            </summary>
            <p>{setup}</p>
            {matches.map((s) => <p key={s.id}>{s.name} · {STATE_LABEL[s.state]} · {s.can_send ? "发送已启用" : "只读"}{s.error ? " · " + s.error : ""}</p>)}
          </details>;
        })}
      </div>
    </dialog>}
  </>;
}
