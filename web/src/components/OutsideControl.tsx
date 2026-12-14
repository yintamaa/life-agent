import { useEffect, useRef, useState } from "react";
import { SendHorizontal, Square } from "lucide-react";
import { api, newOpKey } from "../api";
import type { OutsideSession } from "../types";

export function OutsideControl({ session: o, refreshOutside }: { session: OutsideSession; refreshOutside: () => Promise<void> }) {
  const c = o.control!;
  const [input, setInput] = useState("");
  const opened = useRef(false);
  const [pending, setPending] = useState<"attach" | "detach" | null>(c.lease ? null : "attach");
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
  // A successful POST can precede the node's snapshot. Check it directly
  // instead of waiting for debounced SSE or the periodic list refresh.
  useEffect(() => {
    if (!pending) return;
    if (!!c.lease === (pending === "attach")) {
      setPending(null);
      setError("");
      return;
    }
    if (busy) return;
    let stopped = false;
    let poll: ReturnType<typeof setTimeout>;
    const check = async (delay: number) => {
      await refreshOutside();
      if (!stopped) poll = setTimeout(() => void check(Math.min(delay * 2, 1500)), delay);
    };
    poll = setTimeout(() => void check(200), 100);
    const timeout = setTimeout(() => {
      setPending(null);
      setError("未收到连接状态，请重试。");
    }, 8000);
    return () => { stopped = true; clearTimeout(poll); clearTimeout(timeout); };
  }, [c.lease, pending, busy, refreshOutside]);
  const waiting = o.state === "needs";
  const peer = c.channel === "peer";
  const active = o.state !== "idle";
  const send = async (action: string) => {
    if (busy || (action !== "attach" && (!c.lease || pending))) return;
    if (action === "interrupt" && !confirm(peer ? "向 Claude 发优先停止请求？这会要求它停止当前工作，可能不会立即生效。" : "中断 Codex 当前轮次？")) return;
    const transition = action === "attach" || action === "detach";
    if (transition) setPending(action);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    setBusy(true); setError(""); setInfo("");
    try {
      await api.outsideControl(o.node, o.id, {
        action, lease: c.lease, state: o.state, turn_at: o.turn_at,
        text: action === "send" ? input.trim() : undefined,
        request: question?.id, answers: action === "answer" ? answers : undefined,
      }, newOpKey(), controller.signal);
      if (action === "send" || action === "detach") setInput("");
      if (question && ["answer", "allow", "deny"].includes(action)) setSubmitted(question.id);
      if (action !== "attach" && action !== "detach") setInfo(action === "send" ? "已发送到原会话" : action === "interrupt" ? "已提交中断请求" : "操作已提交");
    } catch (e) {
      setPending(null);
      setError(controller.signal.aborted ? "请求超时，请核对原会话状态。" : (e as Error).message);
      if (transition) void refreshOutside();
    } finally { clearTimeout(timer); setBusy(false); }
  };
  return <div className="outside-controls">
    <div className="outside-actions">
      <span role="status">{pending === "detach" ? "正在断开…" : c.lease ? "已连接原会话" : pending ? "连接中，可先输入" : "原会话未连接"}</span>
      {c.lease && active && <button className="btn btn-ghost btn-sm" disabled={busy || !!pending} onClick={() => send("interrupt")}><Square size={12} />{peer ? "请求停止" : "中断"}</button>}
      {c.lease ? <button className="btn btn-ghost btn-sm" disabled={busy || !!pending} onClick={() => send("detach")}>断开连接</button>
        : !pending && <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => send("attach")}>重新连接</button>}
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
      </section> : waiting && c.lease ? <div className="outside-foot">当前弹窗未转发，请在原窗口处理。{peer && "转发新审批需要启用 PermissionRequest hook。"}</div> :
        <form className="composer" onSubmit={(e) => { e.preventDefault(); if (c.lease && !pending && input.trim()) send("send"); }}>
          <textarea rows={2} aria-label="发给原会话" disabled={busy && !!c.lease} value={input} placeholder={active ? "追加指令…" : "在原会话继续…"} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
          <button className="btn btn-primary btn-sm" disabled={!c.lease || !!pending || !input.trim() || busy}><SendHorizontal size={14} />发送</button>
        </form>}
    {!pending && (busy || error || info) && <div role="status" className={error ? "tl-error" : "composer-hint"}>{busy ? "正在提交…" : error || info}</div>}
  </div>;
}
