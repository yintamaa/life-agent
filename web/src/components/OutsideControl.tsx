import { useEffect, useRef, useState } from "react";
import { SendHorizontal, Square } from "lucide-react";
import { api, newOpKey } from "../api";
import type { OutsideSession } from "../types";

export function OutsideControl({ session: o }: { session: OutsideSession }) {
  const c = o.control!;
  const [input, setInput] = useState("");
  const opened = useRef(false);
  const [connecting, setConnecting] = useState(!c.lease);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState("");
  const question = c.pending?.[0];
  useEffect(() => { setAnswers({}); setInfo(""); setError(""); }, [question?.id]);
  // The panel is keyed by session. Never auto-rejoin on a detach, an
  // updated snapshot, or a second StrictMode effect on the same panel.
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (!c.lease) void send("attach");
  }, []);
  useEffect(() => {
    if (c.lease) { setConnecting(false); setError(""); }
  }, [c.lease]);
  useEffect(() => {
    if (!connecting || busy || c.lease) return;
    const timer = setTimeout(() => {
      setConnecting(false);
      setError("未收到连接状态，请重试。");
    }, 15000);
    return () => clearTimeout(timer);
  }, [c.lease, connecting, busy]);
  const waiting = o.state === "needs";
  const peer = c.channel === "peer";
  const active = o.state !== "idle";
  const send = async (action: string) => {
    if (busy) return;
    if (action === "interrupt" && !confirm(peer ? "向 Claude 发优先停止请求？这会要求它停止当前工作，可能不会立即生效。" : "中断 Codex 当前轮次？")) return;
    if (action === "attach") setConnecting(true);
    setBusy(true); setError(""); setInfo("");
    try {
      await api.outsideControl(o.node, o.id, {
        action, lease: c.lease, state: o.state, turn_at: o.turn_at,
        text: action === "send" ? input.trim() : undefined,
        request: question?.id, answers: action === "answer" ? answers : undefined,
      }, newOpKey());
      if (action === "send" || action === "detach") setInput("");
      if (question && ["answer", "allow", "deny"].includes(action)) setSubmitted(question.id);
      if (action !== "attach" && action !== "detach") setInfo(action === "send" ? "已发送到原会话" : action === "interrupt" ? "已提交中断请求" : "操作已提交");
    } catch (e) { setConnecting(false); setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="outside-controls">
    {!c.lease ? <div className="outside-foot">
      <span className="outside-foot-text">{connecting ? "正在连接原会话…" : "原会话未连接"}</span>
      {!connecting && <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => send("attach")}>重新连接</button>}
    </div> : <>
      <div className="outside-actions">
        <span>已连接原会话</span>
        {active && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("interrupt")}><Square size={12} />{peer ? "请求停止" : "中断"}</button>}
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("detach")}>断开连接</button>
      </div>
      {question ? <section className="outside-question">
        <strong>{question.title}</strong>
        <pre>{question.detail}</pre>
        {question.questions?.map((q) => <label key={q.id}>{q.question}
          <div className="outside-options">{q.options?.map((option) =>
            <button className="btn btn-ghost btn-sm" key={option} disabled={busy} onClick={() => setAnswers({ ...answers, [q.id]: option })}>{option}</button>)}</div>
          <input aria-label={q.question} placeholder="输入回答，多选用逗号分隔" value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
        </label>)}
        {question.id !== submitted && (question.questions?.length ?
          <button className="btn btn-primary btn-sm" disabled={busy || question.questions.some((q) => !answers[q.id]?.trim())} onClick={() => send("answer")}>提交回答</button> :
          <><button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("deny")}>拒绝</button>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => send("allow")}>仅允许这次</button></>)}
      </section> : waiting ? <div className="outside-foot">当前弹窗未转发，请在原窗口处理。{peer && "转发新审批需要启用 PermissionRequest hook。"}</div> :
        <form className="composer" onSubmit={(e) => { e.preventDefault(); if (input.trim()) send("send"); }}>
          <textarea rows={2} aria-label="发给原会话" disabled={busy} value={input} placeholder={active ? "追加指令…" : "在原会话继续…"} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
          <button className="btn btn-primary btn-sm" disabled={!input.trim() || busy}><SendHorizontal size={14} />发送</button>
        </form>}
    </>}
    {!connecting && (busy || error || info) && <div role="status" className={error ? "tl-error" : "composer-hint"}>{busy ? "正在提交…" : error || info}</div>}
  </div>;
}
