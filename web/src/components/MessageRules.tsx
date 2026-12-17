import { Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, isMock, type Commands } from "../api";
import { RUNTIME_LABEL } from "../lib/task";
import type { Conversation, MessageRule, Template } from "../types";

function condition(rule: MessageRule) {
  return [rule.keyword && `包含「${rule.keyword}」`, rule.mention_only && "提及我", rule.include_bots && "含自动消息",
    rule.cooldown_minutes > 0 && `冷却 ${rule.cooldown_minutes} 分钟`].filter(Boolean).join(" · ");
}

export function RuleInfo({ name, rule }: { name?: string; rule: MessageRule }) {
  return <div>
    <strong>{name}{rule.paused && " · 已暂停"}</strong>
    <div>{condition(rule)}</div>
    <small>已触发 {rule.triggered} 次 · 冷却跳过 {rule.cooled} 条{rule.overflow > 0 && ` · 待确认已满跳过 ${rule.overflow} 条`}
      {rule.last_triggered_at && ` · 最近触发 ${new Date(rule.last_triggered_at).toLocaleString()}`}</small>
  </div>;
}

export function MessageRules({ conv, close }: { conv: Conversation; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [flows, setFlows] = useState<Template[]>();
  const [rules, setRules] = useState<MessageRule[]>([]);
  const [chosen, choose] = useState("");
  const [keyword, setKeyword] = useState("");
  const [mention, setMention] = useState(false);
  const notification = conv.platform === "notification";
  const [bots, setBots] = useState(false);
  const [minutes, setMinutes] = useState("5");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let live = true;
    Promise.all([api.templates(), api.messageRules()]).then(([ts, rs]) => {
      if (!live) return;
      setFlows(ts.filter((t) => t.kind === "workflow"));
      setRules(rs.filter((r) => r.conversation_id === conv.id));
    }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; el.close(); };
  }, [conv.id]);
  const available = flows?.filter((t) => !rules.some((r) => r.template_id === t.id));
  const selected = available?.find((t) => t.id === chosen) ?? available?.[0];
  const update = async (rule?: MessageRule, remove = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (rule && remove) {
        await api.deleteMessageRule(rule.id);
        setRules(rules.filter((r) => r.id !== rule.id));
      } else if (rule) {
        const next = await api.pauseMessageRule(rule.id, !rule.paused);
        setRules(rules.map((r) => r.id === next.id ? next : r));
      } else if (selected) {
        const added = await api.addMessageRule({ conversation_id: conv.id, template_id: selected.id,
          keyword: keyword.trim(), include_bots: bots, mention_only: mention, cooldown_minutes: Number(minutes) });
        setRules([...rules, added]); setKeyword(""); setMention(false); setBots(false); choose("");
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <dialog className="modal handoff template-editor" ref={dialog} aria-label="消息规则"
    onCancel={(e) => { e.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={(e) => { e.preventDefault(); update(); }}>
      <div className="handoff-head">消息规则<button type="button" aria-label="关闭" className="handoff-x" disabled={busy} onClick={close}><X size={16} /></button></div>
      <div className="handoff-body">
        <strong className="saved-target">{conv.title} · {conv.source}</strong>
        <a className="rule-history" href={`#/agents?tab=runs&conversation=${encodeURIComponent(conv.id)}`}>查看本会话运行记录</a>
        {conv.source.startsWith("extension:") && !isMock() && <OwnerCommands id={conv.id} />}
        <strong className="saved-target">来信工作流</strong>
        <p className="handoff-hint">仅匹配此会话的新来信。命中后到「Agent → 运行记录」核对消息，确认后才会把这条消息交给第一步。回复也需你确认。</p>
        {rules.map((r) => {
          const name = flows?.find((t) => t.id === r.template_id)?.name;
          return <div key={r.id} className="rule-line">
            <RuleInfo name={name} rule={r} />
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => update(r)}>{r.paused ? "恢复" : "暂停"}</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => {
              if (confirm(`移除「${name}」的消息规则？已生成的运行记录会保留。`)) update(r, true);
            }}><Trash2 size={14} />移除</button>
          </div>;
        })}
        {rules.length > 0 && <p className="handoff-hint">暂停期间的消息不会补触发。每条规则最多保留 50 条待执行确认，超出时跳过新匹配，原消息仍可查看。</p>}
        {selected && <>
          <label className="template-field">命中后创建工作流
            <select value={selected.id} onChange={(e) => choose(e.target.value)}>
              {available?.map((t) => <option key={t.id} value={t.id}>{t.name}{t.draft_reply ? " · 起草回复" : ""}</option>)}
            </select>
          </label>
          <label className="template-field">关键词
            <input value={keyword} onChange={(e) => setKeyword(e.target.value)} required={!mention || bots} maxLength={128} placeholder="例如，发布检查" />
          </label>
          <label className="template-check"><input type="checkbox" checked={mention} onChange={(e) => setMention(e.target.checked)} />仅在提及我时触发</label>
          <label className="template-check"><input type="checkbox" checked={bots} required={notification} onChange={(e) => setBots(e.target.checked)} />
            {notification ? "包含手机通知（必选）" : "包含机器人和自动消息"}
          </label>
          {(notification || bots) && <p className="handoff-hint">自动消息必须指定关键词。请核对来源和内容，避免误触发。{notification && "手机通知只读，标题可能重名。"}</p>}
          <label className="template-field">冷却时间（分钟）
            <input type="number" min={0} max={1440} required value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </label>
          <p className="handoff-hint">同时满足所选条件才触发。冷却期内跳过后续匹配，填 0 则不冷却。匹配范围为主题和正文的前 4000 字，忽略大小写。</p>
        </>}
        {flows && !flows.length && <a href="#/agents?tab=workflow">先去创建工作流</a>}
        {!flows && !error && <span>加载中…</span>}
        {error && <div className="composer-err" role="alert">{error}</div>}
      </div>
      <div className="handoff-foot">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>完成</button>
        {selected && <button className="btn btn-primary" disabled={busy || (notification && !bots) || (!keyword.trim() && (!mention || bots))}>添加规则</button>}
      </div>
    </form>
  </dialog>;
}

function OwnerCommands({ id }: { id: string }) {
  const [cfg, set] = useState<Commands>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api.commands(id).then((c) => { if (live) set(c); })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [id]);
  const choose = async (agent: string) => {
    setBusy(true); setError("");
    try { set(await api.commands(id, agent)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const runtime = cfg?.agent ? RUNTIME_LABEL[cfg.runtime] || "已绑定的助手" : "Codex";
  return <section className="connection-card">
    {cfg && <button type="button" className="owner-switch" role="switch" aria-checked={!!cfg.agent}
      disabled={busy || (!cfg.agent && !cfg.default_agent)} onClick={() => choose(cfg.agent ? "" : cfg.default_agent)}>
      <strong>在此会话用 {runtime} 处理我的指令</strong>
      <span aria-hidden="true">{busy ? "保存中…" : cfg.agent ? "已开启" : "已关闭"}</span>
    </button>}
    {cfg && (cfg.agent || cfg.default_agent
      ? <p className="handoff-hint">开启后，只有你新发的 {cfg.prefix || "/ai 或 /agent"} 指令会创建待确认任务。指令对会话成员可见。到「运行记录」确认后才会执行，不会自动发消息。</p>
      : <p className="handoff-hint">尚未配置 Codex 助手。</p>)}
    {error && <p className="notice" role="alert">{error}</p>}
  </section>;
}
