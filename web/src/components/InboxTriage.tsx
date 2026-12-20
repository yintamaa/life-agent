import { ListFilter, X } from "lucide-react";
import "./inbox-triage.css";
import { useRef, useState } from "react";
import { isMock, postJSON, req } from "../api";
import type { Conversation } from "../types";

type Catalog = { default?: string; models?: { id: string; name: string }[] };
const admin = { "X-Lifeagent-Admin": "1" };
type Settings = { model: string; enabled: boolean; available: boolean; editable: boolean };
const labels = { action: "需要看", fyi: "知悉", noise: "噪音" };

export function TriageHint({ conv }: { conv: Conversation }) {
  if (!conv.tier || conv.is_alert) return null;
  return <div className={`triage-hint ${conv.tier}`}>
    <strong>{labels[conv.tier]}</strong>
    <span>{conv.triage_mode === "ai" ? "AI" : "规则"} · {conv.triage_reason}</span>
  </div>;
}

export function InboxTriage({ onChange, hasFeishu = true }: { onChange?: () => void; hasFeishu?: boolean } = {}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [draft, setDraft] = useState<string>();
  const models = catalog?.models ?? [];
  const selected = settings?.model || "";
  const manual = draft !== undefined || (!!selected && !models.some(m => m.id === selected));
  const unsaved = draft !== undefined && draft.trim() !== selected;
  const update = async (change?: Partial<Pick<Settings, "enabled" | "model">>) => {
    setBusy(true); setError("");
    if (!change) { setSettings(undefined); setDraft(undefined); }
    try {
      const next = !change ? await req<Settings>("/api/triage")
        : await postJSON<Settings>("/api/triage", change, admin);
      setSettings(next);
      if (change) onChange?.();
      if (change?.model !== undefined) setDraft(undefined);
      if (!change && next.editable && next.available) {
        void req<Catalog>("/api/triage/models", { headers: admin }).then(setCatalog).catch(() => setCatalog({}));
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <button className="btn btn-ghost channel-guide-button" aria-label="消息分拣" title="消息分拣"
      onClick={() => { dialog.current?.showModal(); if (hasFeishu && !isMock() && !busy) void update(); }}>
      <ListFilter size={15} />{onChange ? "分拣设置" : "分拣"}
    </button>
    <dialog className="modal inbox-triage" ref={dialog} aria-label="消息分拣设置">
      <header className="handoff-head">消息分拣<button className="handoff-x" aria-label="关闭分拣设置" onClick={() => dialog.current?.close()}><X size={16} /></button></header>
      <div className="handoff-body">
        <div><strong>需要看</strong> · 真人私聊、提到你或来自重要联系人的消息</div>
        <div><strong>知悉</strong> · 群聊动态和普通邮件</div>
        <div><strong>噪音</strong> · 自动通知和规则静音的会话</div>
        {hasFeishu && <>
          <p className="handoff-hint">「今日重点」单独追踪飞书请求和本人承诺。展开标题查看原文，回复会话不会完成事项。稍后提醒会在一小时后回到列表。线上告警单独展示。</p>
          <strong>飞书 AI 分拣</strong>
          <p className="handoff-hint">开启后也会从同一批消息提取待办，关闭后继续使用本地规则。不会自动回复或上报已读。</p>
          <p className="handoff-hint">开启后，本机 Codex 会把 LarkAgentX 待分拣私聊和群聊中近 24 小时的上下文发给模型，判断是否有人在等你处理。每个会话最多 8 条，每条最多 400 字，可能消耗模型额度。分拣使用 Codex 默认登录，不读取个人配置文件。模型不可用时沿用规则。</p>
          {error && <span role="alert">{error}</span>}
          {isMock() ? <span>示例模式仅展示分类</span> : !settings && busy ? <span role="status">正在读取设置…</span> : settings && <>
            <label><input type="checkbox" checked={settings.enabled}
              disabled={busy || !settings.editable || (!settings.enabled && (!settings.available || unsaved))}
              onChange={(e) => void update({ enabled: e.target.checked })} /> 启用飞书 AI 分拣</label>
            {settings.editable && settings.available && <>
              <label className="triage-model">分拣模型
                <select aria-label="分拣模型" value={manual ? "@custom" : selected} disabled={busy}
                  onChange={e => {
                    const model = e.target.value;
                    if (model === "@custom") setDraft(selected);
                    else void update({ model });
                  }}>
                  <option value="">Codex 默认{catalog?.default ? " · " + catalog.default : ""}</option>
                  {models.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
                  <option value="@custom">自定义模型…</option>
                </select>
              </label>
              {manual && <form className="triage-model" onSubmit={e => {
                e.preventDefault();
                if (!busy && draft?.trim()) void update({ model: draft.trim() });
              }}>
                <input aria-label="分拣模型 ID" placeholder="输入模型 ID" maxLength={128} value={draft ?? selected}
                  disabled={busy} onChange={e => setDraft(e.target.value)} />
                <button className="btn btn-primary btn-sm" disabled={busy || !draft?.trim() || draft.trim() === selected}>保存模型</button>
              </form>}
              <p className="handoff-hint" role="status">
                {!catalog ? "正在读取本机模型…" : !models.length ? "未取得模型目录，可手动填写模型 ID。" : ""}
                {unsaved ? "尚未保存，原设置为 " + (selected || "Codex 默认模型") + "。" :
                  "设置独立于小刺对话。关闭分拣会保留模型选择。"}
              </p>
            </>}
            {!settings.editable ? <small>请在运行服务的电脑上修改设置</small>
              : !settings.available && <small>需要启用本机 Codex 和 LarkAgentX，当前使用规则分拣。</small>}
          </>}
        </>}
      </div>
    </dialog>
  </>;
}
