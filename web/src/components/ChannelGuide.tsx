import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PlatformMark, STATE_LABEL } from "../platform";
import type { Source } from "../types";

export function ChannelGuide({ sources }: { sources: Source[] }) {
  const feishu = sources.find((s) => s.platform === "feishu" && s.state !== "disabled")
    ?? sources.find((s) => s.platform === "feishu");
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
        <div className="channel-guide-status">
          <PlatformMark platform="feishu" size={20} />
          <strong>飞书消息同步</strong>
          <span className="task-pill">{!feishu ? "未配置" : feishu.state === "disabled" ? "仅历史消息" : STATE_LABEL[feishu.state]}</span>
        </div>
        {feishu?.can_send && <p className="handoff-hint">可用本人身份发送文字和引用回复。</p>}
        {feishu?.send_blocked && <p className="handoff-hint">{feishu.send_blocked}</p>}
        {feishu?.error && <p className="notice">{feishu.error}</p>}
        {(!feishu || feishu.state === "disabled") && <p className="handoff-hint">在运行服务的电脑上用 <code>lark-cli</code> 登录飞书，授权读取会话和消息。在 <code>config.yaml</code> 中将 <code>feishu.enabled</code> 设为 <code>true</code>，重启服务后开始同步。</p>}
      </div>
    </dialog>}
  </>;
}
