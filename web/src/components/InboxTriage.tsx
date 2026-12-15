import { ListFilter, X } from "lucide-react";
import "./inbox-triage.css";
import { useRef, useState } from "react";
import { isMock, postJSON, req } from "../api";
import type { Conversation } from "../types";

type Settings = { enabled: boolean; available: boolean; editable: boolean };
const labels = { action: "需要看", fyi: "知悉", noise: "噪音" };

export function TriageHint({ conv }: { conv: Conversation }) {
  if (!conv.tier || conv.is_alert) return null;
  return <div className={`triage-hint ${conv.tier}`}>
    <strong>{labels[conv.tier]}</strong>
    <span>{conv.triage_mode === "ai" ? "AI" : "规则"} · {conv.triage_reason}</span>
  </div>;
}

export function InboxTriage() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const update = async (enabled?: boolean) => {
    setBusy(true); setError("");
    try {
      const next = enabled === undefined ? await req<Settings>("/api/triage")
        : await postJSON<Settings>("/api/triage", { enabled }, { "X-Lifeagent-Admin": "1" });
      setSettings(next);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <button className="btn btn-ghost channel-guide-button" aria-label="消息分拣" title="消息分拣"
      onClick={() => { dialog.current?.showModal(); if (!isMock() && !busy) void update(); }}>
      <ListFilter size={15} />分拣
    </button>
    <dialog className="modal inbox-triage" ref={dialog} aria-label="消息分拣设置">
      <header className="handoff-head">消息分拣<button className="handoff-x" aria-label="关闭分拣设置" onClick={() => dialog.current?.close()}><X size={16} /></button></header>
      <div className="handoff-body">
        <div><strong>需要看</strong> · 真人私聊、提到你或来自重要联系人的消息</div>
        <div><strong>知悉</strong> · 群聊动态和普通邮件</div>
        <div><strong>噪音</strong> · 自动通知和规则静音的会话</div>
        <p className="handoff-hint">阅读不会移出列表。回复或标记已处理后，记录仍在「全部」。线上告警单独展示。</p>
        <strong>飞书 AI 分拣</strong>
        <p className="handoff-hint">开启后，本机 Codex 会把 LarkAgentX 待分拣私聊和群聊中近 24 小时的上下文发给模型，判断是否有人在等你处理。每个会话最多 8 条，每条最多 400 字，可能消耗模型额度。模型不可用时沿用规则。</p>
        {error && <span role="alert">{error}</span>}
        {isMock() ? <span>示例模式仅展示分类</span> : settings && <>
          <label><input type="checkbox" checked={settings.enabled}
            disabled={busy || !settings.editable || (!settings.enabled && !settings.available)}
            onChange={(e) => void update(e.target.checked)} /> 启用飞书 AI 分拣</label>
          {!settings.editable ? <small>请在运行服务的电脑上修改设置</small>
            : !settings.available && <small>需要启用本机 Codex 和 LarkAgentX，当前使用规则分拣。</small>}
        </>}
      </div>
    </dialog>
  </>;
}
