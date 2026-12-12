import { useEffect, useState } from "react";
import { SendHorizontal, Square } from "lucide-react";
import { api, newOpKey } from "../api";
import type { OutsideSession } from "../types";

export function OutsideControl({ session: o }: { session: OutsideSession }) {
  const c = o.control!;
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState("");
  const question = c.pending?.[0];
  useEffect(() => { setAnswers({}); setInfo(""); setError(""); }, [question?.id]);
  const waiting = o.state === "needs";
  const peer = c.channel === "peer";
  const active = o.state !== "idle";
  const send = async (action: string) => {
    if (busy) return;
    if (action === "delegate" && !confirm("允许小刺向这个原会话派发便签并读取对应回执？任务沿用原会话权限。断开接管或撤销授权后停止派活。")) return;
    if (action === "interrupt" && !confirm(peer ? "向 Claude 发优先停止请求？这会中断当前工作并启动一轮停止确认。" : "中断 Codex 当前轮次？")) return;
    if (action === "detach" && c.delegate && !confirm("断开会撤销小刺派活权限，已提交的工作仍会在原窗口继续。")) return;
    setBusy(true); setError(""); setInfo("");
    try {
      await api.outsideControl(o.node, o.id, {
        action, lease: c.lease, turn_at: o.turn_at,
        text: action === "send" ? input.trim() : undefined,
        request: question?.id, answers: action === "answer" ? answers : undefined,
      }, newOpKey());
      if (action === "send") setInput("");
      if (question && ["answer", "allow", "deny"].includes(action)) setSubmitted(question.id);
      setInfo(action === "send" ? "消息已收取" : action === "interrupt" ? "已提交中断请求" : "操作已提交");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="outside-controls">
    {!c.lease ? <div className="outside-foot">
      <span className="outside-foot-text">连接{peer ? " Claude 消息通道" : " Codex 共享服务"}，在原会话继续。小刺派活需另行授权。</span>
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => send("attach")}>接管会话</button>
    </div> : <>
      <div className="outside-actions">
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send(c.delegate ? "revoke" : "delegate")}>{c.delegate ? "撤销小刺派活" : "允许小刺派活"}</button>
        {active && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("interrupt")}><Square size={12} />{peer ? "请求停止" : "中断"}</button>}
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("detach")}>断开接管</button>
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
    {(busy || error || info) && <div role="status" className={error ? "tl-error" : "composer-hint"}>{busy ? "正在提交…" : error || info}</div>}
  </div>;
}
