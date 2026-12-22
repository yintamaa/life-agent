import { composerKeyDown, deliveryState, liveKeys, queueKey, retryDelay, type Delivery } from "../packages/composer";
import { TurnStop } from "../packages/composer/TurnStop";
import { createOutbox } from "../packages/composer/outbox";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ImagePlus, SendHorizontal, X } from "lucide-react";
import { outsideDraftKey } from "../lib/agents";
import { drafts } from "../lib/useSessionDraft";
import { supports } from "../lib/outsideControl";
import { api, ApiError, newOpKey } from "../api";
import "./OutsideControl.css";
import { OutsideEffort } from "./OutsideEffort";
import type { NativeSkill, OutsideSession } from "../types";

const outboxes = new Map<string, ReturnType<typeof createOutbox>>();
function forSession(key: string) {
  let box = outboxes.get(key);
  if (!box) {
    const saved = drafts.read(key);
    const outbox = createOutbox(saved.text, !!saved.fields.review);
    outbox.subscribe(() => {
      const { text, pending, unknown, review, images, skill } = outbox.snapshot();
      const check = pending || unknown || review || images.length || skill;
      const last = drafts.read(key);
      if (text !== last.text || !!check !== !!last.fields.review) {
        drafts.replace(key, last, { text, fields: check ? { review: "1" } : {} });
      }
    });
    outboxes.set(key, outbox);
    box = outbox;
  }
  return box;
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

export function OutsideControl({ session: o, queued, opened, sequence, refreshOutside, settingsRevision, stopHost }: {
  settingsRevision?: number;
  opened: { current: { manual: boolean; attempts: number; channel: string } };
  sequence: number;
  queued?: number;
  session: OutsideSession;
  refreshOutside: () => Promise<void>;
  stopHost: HTMLElement | null;
}) {
  const c = o.control!;
  const box = forSession(outsideDraftKey(o));
  const draft = useSyncExternalStore(box.subscribe, box.snapshot);
  const { text: input, images, skill, unknown } = draft;
  const file = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const imageRead = useRef<number>();
  const [imageCancelled, setImageCancelled] = useState(false);
  const [imageError, setImageError] = useState("");
  function clearImageFeedback() {
    setImageCancelled(false);
    setImageError("");
  }
  function resetImageEdit() {
    imageRead.current = undefined;
    setReading(false);
    clearImageFeedback();
  }
  function beginImageEdit() {
    if (!intent) return;
    cancel();
    setImageCancelled(true);
  }
  const [skills, setSkills] = useState<NativeSkill[]>();
  const [loading, setLoading] = useState(false);
  const addImages = async (files: File[]) => {
    if (!files.length) return;
    beginImageEdit();
    if (imageRead.current !== undefined) return;
    if (files.length + images.length > 4 || files.some((f) => !["image/png", "image/jpeg"].includes(f.type)) ||
        [...images, ...files].reduce((size, f) => size + f.size, 0) > 4 * 1024 * 1024) {
      setImageError("未添加图片。最多 4 张 PNG 或 JPEG，合计不超过 4 MiB。");
      return;
    }
    setReading(true); setError("");
    setImageError("");
    box.edit({});
    const revision = box.snapshot().revision;
    imageRead.current = revision;
    try {
      const added = await Promise.all(files.map(async (f) => ({ url: await readImage(f), size: f.size })));
      if (imageRead.current !== revision) return;
      const current = box.snapshot();
      if (current.revision === revision && !current.pending) {
        box.edit({ images: [...current.images, ...added] });
      } else setImageError("草稿已变更，请重新添加图片。");
    } catch (e) {
      if (imageRead.current === revision) setImageError((e as Error).message + "，请重新添加图片。");
    } finally {
      if (imageRead.current === revision) {
        imageRead.current = undefined;
        setReading(false);
      }
    }
  };
  const loadSkills = async () => {
    if (!c.lease || loading) return;
    setLoading(true); setError("");
    try {
      const { skills } = await api.outsideNative(o.node, o.id, c.lease, true);
      if (skills?.length) setSkills(skills);
      else setError("当前工作目录没有可用技能。");
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };
  const [pending, setPending] = useState<"attach" | "detach" | null>(null);
  const [sending, setBusy] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const busy = sending || adjusting;
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState("");
  const question = c.pending?.[0];
  useEffect(() => { setAnswers({}); setInfo(""); setError(""); resetImageEdit(); }, [question?.id, box]);
  const [intent, setIntent] = useState<Delivery>();
  const posting = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [retry, setRetry] = useState(0);
  const join = opened.current;
  const manual = join.manual;
  const target = JSON.stringify([o.node, o.id, o.session_id, o.started_at, o.cwd, o.pid, c.channel,
    o.state, o.turn_at, c.turn_id, sequence, !!c.owner_input, !!question, draft.revision]);
  const cancel = (message = "") => { setIntent(undefined); setInfo(message); };
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void refreshOutside(); };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshOutside]);
  // A successful POST can precede the node's snapshot. Check it directly
  // instead of waiting for debounced SSE or the periodic list refresh.
  useEffect(() => {
    if (!pending && !c.reconnect) return;
    if (pending && (pending === "attach" ? !!c.lease : !c.lease && !c.reconnect)) {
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
    const timeout = pending ? setTimeout(() => {
      setPending(null);
      setError("未收到连接状态，请重试。");
    }, 8000) : undefined;
    return () => { stopped = true; clearTimeout(poll); clearTimeout(timeout); };
  }, [c.lease, c.reconnect, pending, busy, refreshOutside]);
  const waiting = o.state === "needs";
  const peer = supports(c, "relay");
  const acp = supports(c, "resume");
  const terminal = supports(c, "terminal");
  const queue = supports(c, "queue");
  const canImage = supports(c, "images");
  const canSkill = supports(c, "skills");
  const owner = peer && c.owner_input;
  const preciseStop = owner && !!c.turn_id;
  const active = o.state === "working" || o.state === "needs";
  const hasDraft = !draft.pending && !draft.review && !reading && !!(input.trim() || images.length || skill);
  const canSend = !!c.lease && !pending && !busy && hasDraft;
  const canSubmit = hasDraft && !intent && pending !== "detach" && (!busy || pending === "attach");
  const primary = owner ? "owner" : "send";
  // A lost POST may never have reached the server. Do not replay it into a different turn.
  const retryTarget = JSON.stringify([o.started_at, o.pid, c.lease, o.state, o.turn_at, c.turn_id,
    !!owner, peer, queue, terminal, canImage, canSkill]);
  const unchanged = unknown && unknown.revision === draft.revision;
  const canRetry = unchanged && !draft.conflict && unknown.target === retryTarget && !question && !waiting;
  const retryLabel = unknown?.action === "queue" ? "排到下一轮" : unknown?.action === "owner" ? "本人输入" :
    peer ? "转达" : active && !terminal ? "立即追加" : "发送";
  const enterRetry = canRetry && unknown.action === primary;
  const enterHint = unknown ? enterRetry ? "Enter 原号重试" : "请先处理下方回执" : "Enter 发送";
  const queueShortcut = active && queue && !unknown;
  const keyHint = queueShortcut ? liveKeys : enterHint + " · Shift+Enter 换行";
  const stop = stopHost && c.lease && active ? () => send(preciseStop ? "abort" : "interrupt") : undefined;
  function enqueue() {
    if (!hasDraft) return;
    if (intent) cancel();
    if (unknown) setError("请核对上一条消息后再排队。");
    else if (!queue) setError("原会话不支持排队，草稿已保留。");
    else if (!canSend) setError("当前无法排队，请确认连接后重试。");
    else void send("queue");
  }
  function submit() {
    if (!canSubmit) return;
    clearImageFeedback();
    if (unknown && (!enterRetry || !canSend)) {
      setError(canRetry ? "请在回执中选择原号重试。" : "请核对上一条消息后再发送。");
      return;
    }
    if (canSend) { void send(primary); return; }
    if (manual) { setError("已手动断开，请先重新连接。草稿已保留。"); return; }
    setIntent({ target, text: input, until: Date.now() + 3000 });
    setError(""); setInfo("");
    if (!c.reconnect && !pending && !busy) void send("attach");
  }
  const send = async (action: string) => {
    const cancelRetry = action === "detach" && !!c.reconnect;
    if (posting.current || busy || (!cancelRetry && action !== "attach" && (!c.lease || pending))) return;
    const message = action === "queue" || action === "send" || action === "owner";
    if (message && !canSend) return;
    const ticket = message ? box.begin(action, newOpKey, retryTarget) : undefined;
    if (message && !ticket) { setError("请核对上一条消息后再发送。"); return; }
    if (message) clearImageFeedback();
    const transition = action === "attach" || action === "detach";
    posting.current = true;
    if (transition) {
      join.manual = action === "detach";
      join.channel = c.channel;
      if (join.manual) { cancel(); resetImageEdit(); }
      setPending(action);
    }
    const restoreFocus = message && document.activeElement === editor.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    setBusy(true); setError(""); setInfo("");
    const key = ticket?.key ?? newOpKey();
    try {
      await api.outsideControl(o.node, o.id, {
        action, channel: c.channel, lease: c.lease, state: o.state, turn_at: o.turn_at,
        turn_id: c.turn_id, text: message ? input : undefined,
        images: message && images.length ? images.map((x) => x.url) : undefined,
        skill: message && skill ? skill : undefined,
        request: cancelRetry ? c.reconnect : question?.id, answers: action === "answer" ? answers : undefined,
      }, key, controller.signal);
      if (ticket) box.finish(ticket, "ok");
      void refreshOutside();
      if (question && ["answer", "allow", "deny"].includes(action)) setSubmitted(question.id);
      if (action !== "attach" && action !== "detach") setInfo(action === "queue" ? "已加入原生队列" : action === "owner" ? "Claude 已接收本人输入" :
        action === "send" ? (peer ? "Claude 已收到转达消息" : terminal ? "已提交到原终端" : active ? "已追加到当前轮次" : "已发送到原会话") : (action === "interrupt" || action === "abort") ? "已提交停止请求" : "操作已提交");
    } catch (e) {
      setPending(null);
      if (action === "detach") join.manual = false;
      if (action === "attach") setRetry(n => n + 1);
      const rejected = e instanceof ApiError && e.status < 500;
      const conflict = e instanceof ApiError && e.status === 409 && e.message.includes("该操作已提交");
      if (ticket) box.finish(ticket, conflict ? "conflict" : rejected ? "rejected" : "unknown");
      setError(ticket && (!rejected || conflict) ? "" : controller.signal.aborted ? "请求超时，请核对原会话状态。" : (e as Error).message);
      void refreshOutside();
    } finally {
      clearTimeout(timer); posting.current = false; setBusy(false);
      if (restoreFocus) requestAnimationFrame(() => {
        if (document.activeElement === document.body) editor.current?.focus({ preventScroll: true });
      });
    }
  };
  // Only retry attaching. A sent request with an unknown outcome is never retried.
  useEffect(() => {
    if (manual || busy || pending || c.reconnect || question) return;
    if (c.lease) { join.channel = c.channel; join.attempts = 0; return; }
    if (join.channel && join.channel !== c.channel) return;
    const delay = retryDelay(join.attempts);
    if (delay == null) return;
    const timer = setTimeout(() => {
      join.attempts++;
      void send("attach");
    }, join.channel ? delay : 0);
    return () => clearTimeout(timer);
  }, [manual, busy, pending, c.lease, c.reconnect, c.channel, question, retry]);
  useEffect(() => {
    if (!intent) return;
    const state = deliveryState(intent, target, input, canSend);
    if (state === "cancel" || manual || question || waiting) {
      cancel("会话状态已变化，未发送。请核对草稿。");
      return;
    }
    if (state === "send") {
      cancel();
      void send(primary);
      return;
    }
    const timer = setTimeout(() => cancel("连接超时，未发送。草稿已保留。"), intent.until - Date.now());
    return () => clearTimeout(timer);
  }, [intent, target, input, canSend, manual, waiting, question]);
  return <div className="outside-controls" data-connection={c.lease ? "ready" : manual ? "off" : "waiting"}>
    {stopHost && stop && createPortal(
      <TurnStop kind={peer && !preciseStop ? "request" : "turn"} onStop={stop} disabled={busy || !!pending}
        shortcut={!intent && !waiting && !question}/>, stopHost)}
    <div className="outside-actions">
      <span className="connection-label" role="status">{pending === "detach" ? "正在断开…" : c.lease ? (acp ? "已恢复 agy 原会话 · ACP" : terminal ? "已连接 agy 原终端" : "原会话已连接") : c.reconnect ? "连接中断，正在自动重连" : pending ? "连接中，可先输入" : "原会话未连接"}</span>
      {!!queued && <span>排队中 {queued >= 100 ? "100+" : queued}</span>}
      {peer && <span>{c.owner_input ? "本人输入可用" : "跨会话转达"}</span>}
      {c.lease || c.reconnect ? <button className="btn btn-quiet btn-sm disconnect" disabled={busy || !!pending || (acp && active)} onClick={() => send("detach")}>{c.reconnect ? "停止重连" : "断开连接"}</button>
        : !pending && <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => { join.attempts = 0; void send("attach"); }}>重新连接</button>}
    </div>
    {question ? <section className="outside-question">
        <strong>{question.title}</strong>
        <pre>{question.detail}</pre>
        {question.questions?.map((q) => <label key={q.id}>{q.question}
          <div className="outside-options">{q.options?.map((option) =>
            <button className="btn btn-ghost btn-sm" key={option} disabled={busy} onClick={() => setAnswers({ ...answers, [q.id]: q.multi && answers[q.id] ? answers[q.id] + ", " + option : option })}>{option}</button>)}</div>
          <input aria-label={q.question} placeholder="输入回答，多选用逗号分隔" value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
        </label>)}
        {question.id !== submitted && (question.questions?.length ?
          <>{acp && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("deny")}>取消回答</button>}
          <button className="btn btn-primary btn-sm" disabled={busy || question.questions.some((q) => !answers[q.id]?.trim())} onClick={() => send("answer")}>提交回答</button></> :
          <><button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send("deny")}>拒绝</button>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => send("allow")}>仅允许这次</button></>)}
      </section> : waiting && c.lease ? <div className="outside-foot">当前弹窗未转发，请在原窗口处理。{peer && "转发新审批需要启用 PermissionRequest hook。"}</div> :
        <form className="composer native-composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {!!images.length && <div className="native-images">{images.map((img, i) =>
            <button type="button" key={i} aria-label={`移除图片 ${i + 1}`} disabled={busy} onClick={() => box.edit({ images: images.filter((_, n) => i !== n) })}>
              <img src={img.url} alt={`图片 ${i + 1}`} /><X size={12} />
            </button>)}</div>}
          <textarea ref={editor} rows={2} enterKeyHint="send" aria-label="发给原会话" title={keyHint} value={input}
            placeholder={peer ? "发给 Claude…" : terminal ? "发送到 agy 原终端…" : active ? (queue ? "追加到当前轮次，或排到下一轮…" : "追加到当前轮次…") : "在原会话继续…"} onChange={(e) => {
              clearImageFeedback();
              if (intent) cancel("已取消等待，修改后可重新发送");
              else setInfo("");
              box.edit({ text: e.target.value });
              setError("");
             }}
            onPaste={(e) => { if (canImage && e.clipboardData.files.length) { e.preventDefault(); void addImages(Array.from(e.clipboardData.files)); } }}
            onKeyDown={event => composerKeyDown(event, {
              submit,
              queue: active ? enqueue : undefined,
              stop: intent ? () => cancel("已取消发送") : stop,
            })} />
          {intent && <div className="delivery-wait" role="status">3 秒内恢复将发送 · 编辑即取消<button type="button" onClick={() => cancel("已取消发送")}>取消发送</button></div>}
          {c.lease && supports(c, "effort") && <OutsideEffort key={JSON.stringify([o.node, o.id, c.lease, c.turn_id, o.state])}
            session={o} revision={settingsRevision} disabled={busy || !!intent || !!pending || !!unknown}
            onPending={setAdjusting} />}
          {c.lease && !supports(c, "effort") && <span className="effort-hint">{c.channel === "app-server" ? "升级节点后可调整思考等级" : "请在原窗口调整思考等级"}</span>}
          <div className="native-buttons">
            {canImage && <>
              <input hidden ref={file} type="file" multiple accept="image/png,image/jpeg" onChange={(e) => { void addImages(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
              <button className="icon-btn" type="button" title="添加图片" aria-label="添加图片" disabled={reading || (busy && !!c.lease)} onClick={() => {
                // Reconnection can finish while the native picker is still open.
                beginImageEdit();
                file.current?.click();
              }}><ImagePlus size={16} /></button>
            </>}
            {canSkill && (skills ? <select aria-label="选择技能" value={skill} disabled={busy} onChange={(e) => box.edit({ skill: e.target.value })}>
                <option value="">技能</option>
                {skills.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.scope}</option>)}
              </select> : <button type="button" className="btn btn-ghost btn-sm" disabled={loading || !c.lease || busy} onClick={loadSkills}>{loading ? "读取中…" : "技能"}</button>)}
            <span className="key-guide">{keyHint}</span>
            <div className="native-send">
              {active && queue && <button type="button" className="btn btn-quiet btn-sm" disabled={!canSend || !!unknown} onClick={enqueue}
                aria-label="排到下一轮" title={`排到下一轮（${queueKey}）`}>排队</button>}
              {owner && <button type="button" className="btn btn-quiet btn-sm" disabled={!canSend || !!unknown} onClick={() => send("send")}>转达</button>}
              {!enterRetry && <button className="btn btn-primary btn-sm" disabled={!canSubmit || (manual && !c.lease) || !!unknown}><SendHorizontal size={16} />{draft.pending ? "发送中" : intent ? "等待连接" : !c.lease && !manual ? "连接并发送" : owner ? "本人输入" : peer ? "转达" : active && !terminal ? "插话" : "发送"}</button>}
            </div>
          </div>
        </form>}
    {!question && (imageCancelled || imageError) && <div role="status" className={imageError ? "tl-error" : "composer-hint"}>
      {imageCancelled && "已取消待发。"}{imageError || "确认草稿后请重新发送。"}
    </div>}
    {draft.review && <div role="status" className="tl-error receipt-note">
      <span>只恢复了文字。请核对原会话的送达情况、图片和技能后再发。</span>
      <button type="button" className="btn btn-quiet" onClick={() => box.acknowledge()}>已核对</button>
    </div>}
    {unknown && <div role="status" className="tl-error receipt-note">
      <span>{draft.conflict ? "请求已登记，请先核对原会话，避免重复发送。" :
        !unchanged ? "上一条送达情况未知。已保留新草稿，请先核对原会话。" :
        !canRetry ? "会话状态已变化，无法直接重试。请先核对原会话。" :
        "未确认送达。请先查看原会话，未收到可按原编号重试。"}</span>
      <div className="receipt-actions">
        {canRetry && <button type="button" className={enterRetry ? "btn btn-primary" : "btn btn-ghost"} disabled={!canSend}
          onClick={e => { if (e.detail === 0) editor.current?.focus({ preventScroll: true }); void send(unknown.action); }}>原号重试 · {retryLabel}</button>}
        <button type="button" className="btn btn-quiet" onClick={e => { box.acknowledge(); setError(""); setInfo("已核对，下次发送将使用新编号"); if (e.detail === 0) editor.current?.focus(); }}>已核对</button>
      </div>
    </div>}
    {draft.pending && !busy && <div role="status" className="composer-hint">上一条正在发送，可继续起草。</div>}
    {!pending && (busy || error || info) && <div role="status" className={error ? "tl-error" : "composer-hint"}>{busy ? "正在提交…" : error || info}</div>}
  </div>;
}
