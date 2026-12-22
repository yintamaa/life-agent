import { sendOnEnter } from "../packages/composer";
import { createDeliveryStore } from "../packages/composer/deliveryStore";
import { Check, CircleAlert, Copy, Eye } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { supports } from "../lib/outsideControl";
import { api, ApiError, newOpKey } from "../api";
import { activityLine, AGENT_STATE, elapsed, type AgentState } from "../lib/agents";
import { RUNTIME_LABEL } from "../lib/task";
import { useNow } from "../lib/useNow";
import type { NativeView, OutsideSession, TaskEvent } from "../types";
import { outsideItem } from "./AgentRow";
import { OutsideControl } from "./OutsideControl";
import { StatusMark } from "./StatusMark";
import { EventView, Steps, ToolRow, toItems, toRows } from "./TaskDetail";

/** "终端" / " VS Code ": Latin names get spaces inside Chinese text. */
const spaced = (w: string) => (/^[\x00-\x7f]+$/.test(w) ? ` ${w} ` : w);

/** The command that continues the session in another terminal (after quitting the original). */
function resumeCommand(o: OutsideSession): string {
  const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const cli = o.runtime === "agy" ? `agy --conversation ${q(o.session_id)}` : o.runtime === "codex" ? `codex resume ${q(o.session_id)}` : `claude --resume ${q(o.session_id)}`;
  return o.cwd ? `cd ${q(o.cwd)} && ${cli}` : cli;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn btn-ghost outside-copy" onClick={() => {
      navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); }).catch(() => {});
    }}>
      {done ? <Check size={13} /> : <Copy size={13} />} {done ? "已复制" : label}
    </button>
  );
}

/**
 * Live view of a session started elsewhere. A takeover forks its history.
 */
export function OutsideDetail({ displayTitle, refreshOutside, node, id, session, listed, version, onOpen }: {
  onOpen: (id: string) => void;
  displayTitle?: string;
  refreshOutside: () => Promise<void>;
  node: string;
  id: string;
  /** the latest listing (undefined once the session is gone) */
  session?: OutsideSession;
  /** the listing has loaded at least once (so a missing session has ended) */
  listed: boolean;
  version: number;
}) {
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [err, setErr] = useState("");
  const [gone, setGone] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const lastSeq = useRef(0);
  // One read at a time: a poll tick while a slow read is out waits for it instead of discarding it.
  const inflight = useRef<string | null>(null);
  const key = `${node}:${id}`;
  const current = useRef(key);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Keep the header after the session ends.
  const [last, setLast] = useState<OutsideSession | undefined>(session);
  useEffect(() => { if (session) setLast(session); }, [session]);

  useEffect(() => {
    current.current = key;
    lastSeq.current = 0;
    setEvents([]); setErr(""); setGone(false); setLoaded(false); setLast(session);
    stick.current = true;
  }, [key]);

  // Keep explicit disconnect and retry budget across gaps in the scanner.
  const opened = useRef({ manual: false, attempts: 0, channel: "" });
  const [native, setNative] = useState<NativeView>();
  const agyACP = supports(session?.control, "resume");
  const lease = supports(session?.control, "stream") ? session?.control?.lease : undefined;
  const working = session?.state === "working";
  useEffect(() => {
    setNative(undefined);
    if (!lease) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let turn: string | undefined;
    const read = async () => {
      let delay = 1800;
      if (!document.hidden) {
        try {
          const next = await api.outsideNative(node, id, lease, false, controller.signal);
          if (controller.signal.aborted) return;
          if (turn !== next.turn) void refreshOutside();
          turn = next.turn;
          setNative(next);
          if (working || turn) delay = 250;
        } catch { if (!controller.signal.aborted) { void refreshOutside(); delay = 3000; } }
      }
      if (!controller.signal.aborted) timer = setTimeout(read, delay);
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [node, id, lease, working, refreshOutside]);

  const stopped = session?.state === "stopped";
  const revision = stopped && !err && !gone ? session.updated_at : version;
  useEffect(() => {
    const k = key;
    if (inflight.current === k) return;
    inflight.current = k;
    api.outsideEvents(node, id, lastSeq.current).then((evs) => {
      if (current.current !== k) return;
      setLoaded(true); setErr(""); setGone(false);
      const fresh = evs.filter((e) => e.seq > lastSeq.current);
      if (!fresh.length) return;
      lastSeq.current = fresh[fresh.length - 1].seq;
      setEvents((prev) => [...prev, ...fresh]);
    }).catch((e) => {
      if (current.current !== k) return;
      setLoaded(true);
      if (e instanceof ApiError && e.status === 404) setGone(true);
      else setErr(String((e as Error).message ?? e));
    }).finally(() => { if (inflight.current === k) inflight.current = null; });
  }, [key, node, id, revision, native?.revision]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events, native?.text, native?.tool]);

  // agy can return an ACP reply before exporting it to the JSONL transcript.
  const lastEvent = events[events.length - 1];
  const exported = agyACP && !native?.turn && lastEvent?.type === "text" && lastEvent.payload.text?.trim() === native?.text?.trim();
  const rows = useMemo(() => toRows(toItems(events)), [events]);
  const o = session ?? last;
  // Listed again (a node that reconnected) wins over an earlier 404.
  const ended = session ? false : gone || listed;
  const st: AgentState = ended ? "stopped" : (o?.state ?? "idle");
  const live = st === "working" || st === "needs";
  const item = o ? outsideItem(o) : undefined;
  const now = useNow(live && !!o?.turn_at);

  return (
    <section className="task-detail" aria-label={o?.title ?? "外部会话"}>
      <header className="thread-head task-head">
        <div className="thread-title">
          <span className="thread-name">{displayTitle ?? item?.title ?? id}</span>
          <span className="thread-meta task-meta">
            <span className={`task-pill tone-${AGENT_STATE[st].tone}`}>{ended ? "已结束" : AGENT_STATE[st].label}</span>
            {o && <span className="task-chip">{RUNTIME_LABEL[o.runtime] ?? o.runtime}</span>}
            {o && <span className="task-chip">{o.where}</span>}
            <span className="task-chip">{node}</span>
          </span>
        </div>
      </header>
      {o?.cwd && (
        <div className="task-workdir is-static" title={o.cwd}><span>{o.cwd}</span></div>
      )}

      <div className="thread-body task-body" ref={scroller}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {err && <div className="tl-error">读不到这个会话的记录：{err}</div>}
        {!err && !native?.text && rows.length === 0 && <div className="thread-empty">{loaded ? "这个会话还没有记录" : "加载中…"}</div>}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && live} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} /> : <EventView ev={r.it.ev} />}
          </Fragment>
        ))}
        {native?.text && !exported && <div className="native-stream" key={native.item}>{native.text}</div>}
        {native?.failure && <div role="alert" className="tl-error">{native.failure}</div>}
      </div>

      {live && o && (
        <div className={`run-bar is-${st}`} role="status">
          <StatusMark state={st} />
          <span className="run-bar-what">{native?.tool || activityLine(st, item?.activity)}</span>
          {o.turn_at && <span className="run-bar-time">已运行 {elapsed(o.turn_at, now)}</span>}
        </div>
      )}
      {session?.control && (!stopped || agyACP) && <OutsideControl sequence={lastEvent?.seq ?? 0} opened={opened} queued={native?.queued} session={session} refreshOutside={refreshOutside} />}
      {session && !agyACP && <BranchOrResume session={session} onOpen={onOpen} />}
      {(!session?.control || (stopped && !agyACP)) && <div className="outside-foot">
        <Eye size={14} className="outside-foot-icon" aria-hidden />
        <span className="outside-foot-text">
          {ended ? "会话已移出列表或节点已离线。"
            : stopped ? "仅显示已保存的记录。用下方命令可在原机器上继续原会话。"
            : o?.runtime === "agy" ? "请在原窗口操作。下次用 lifeagent agy 启动，可从这里连接原终端。"
            : st === "needs" ? `它在${spaced(o?.where ?? "原窗口")}里等你确认，请到那里处理。`
            : `暂时无法直连，请在${spaced(o?.where ?? "原窗口")}里继续，或检查节点的会话控制设置。`}
        </span>
        {o && stopped && (
          <span className="outside-resume">
            <code>{resumeCommand(o)}</code>
            <CopyButton text={resumeCommand(o)} label="复制" />
          </span>
        )}
      </div>}
    </section>
  );
}

const forkDeliveries = createDeliveryStore();

function BranchOrResume({ session, onOpen }: { session: OutsideSession; onOpen: (id: string) => void }) {
  const stopped = session.state === "stopped";
  const original = session.runtime === "agy";
  const idle = original ? stopped && !!session.resume_original : session.state === "idle" || stopped;
  const storeKey = JSON.stringify(["fork", session.node, session.id, original ? "original" : "branch"]);
  const store = forkDeliveries(storeKey);
  const draft = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const [expanded, setExpanded] = useState(() => !!(draft.pending || draft.unknown || draft.text || draft.resultRef));
  const inputId = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const receiptAction = useRef<HTMLButtonElement>(null);
  const triggerBtn = useRef<HTMLButtonElement>(null);

  const sending = !!draft.pending;
  const unknown = draft.unknown;
  const target = JSON.stringify([session.node, session.id, original]);
  const canRetry = !!unknown && !draft.conflict && unknown.revision === draft.revision && unknown.target === target && idle;
  const open = expanded || sending || !!unknown || !!draft.resultRef;

  if (!open) return idle ? (
    <div className="takeover">
      <button ref={triggerBtn} type="button" className={stopped ? "btn btn-primary" : "btn btn-quiet btn-sm"} onClick={() => setExpanded(true)}>
        {original ? "继续原会话" : stopped ? "从历史继续" : "创建分支"}
      </button>
    </div>
  ) : null;

  async function submit(retryUnknown = false) {
    if (sending || !idle) return;
    if (unknown && !retryUnknown) {
      receiptAction.current?.focus({ preventScroll: true });
      return;
    }
    const ticket = store.begin({ target, newKey: newOpKey, retryUnknown });
    if (!ticket) return;
    try {
      const task = await api.createTask({
        node: session.node, outside_id: session.id, resume_original: original || undefined, instruction: ticket.text,
        title: (original ? "续聊 · " : "分支 · ") + (session.title || ticket.text.slice(0, 32)),
      }, ticket.key!);
      if (editor.current?.isConnected) {
        store.finish(ticket, "ok", { clearOnOk: true });
        onOpen(task.id);
      } else {
        store.finish(ticket, "ok", { clearOnOk: true, resultRef: task.id });
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        store.finish(ticket, "conflict", { error: "任务正在创建中，请先核对会话列表，避免重复创建。" });
        return;
      }
      if (e instanceof ApiError && e.status < 500) {
        store.finish(ticket, "rejected", { error: e.message });
        return;
      }
      const detail = e instanceof Error && e.message ? `（${e.message}）` : "";
      store.finish(ticket, "unknown", {
        error: `未确认创建结果${detail}。请先核对会话列表，未创建可按原编号重试。`,
      });
    }
  }

  return (
    <div className="takeover" aria-busy={sending || undefined}>
      {draft.resultRef && (
        <div role="status" className="delivery-receipt is-ok">
          <span className="delivery-receipt-msg">
            <Check size={14} aria-hidden />
            <span>{original ? "已续聊原会话" : "已创建新会话"}</span>
          </span>
          <div className="delivery-receipt-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => {
              const id = draft.resultRef!;
              store.clearResult();
              onOpen(id);
            }}>打开会话</button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => store.clearResult()}>关闭</button>
          </div>
        </div>
      )}
      <label htmlFor={inputId}>{original ? "新消息会写入原 agy 会话。请保持原窗口关闭，执行遵循本机权限设置。" : "新任务会继承历史并共用工作目录。后续消息只发到分支，请避免同时修改相同文件。"}</label>
      <textarea ref={editor} id={inputId} autoFocus readOnly={sending} enterKeyHint={unknown ? "done" : "send"}
        onKeyDown={e => { sendOnEnter(e, () => void submit(false)); }} rows={2} value={draft.text}
        placeholder="接下来要做什么？" title={(unknown ? "请先处理下方回执" : "Enter 发送") + "，Shift+Enter 换行"}
        onChange={(e) => { if (!sending) store.edit(e.target.value); }} />
      {unknown ? (
        <div role="alert" className="delivery-receipt">
          <span className="delivery-receipt-msg">
            <CircleAlert size={14} aria-hidden />
            <span>{draft.error || (draft.conflict ? "任务正在创建中，请先核对会话列表。" : canRetry ? "未确认创建结果，请先核对会话列表，未创建可按原编号重试。" : "上一条创建结果未知，已保留当前草稿。请先核对会话列表。")}</span>
          </span>
          <div className="delivery-receipt-actions">
            {canRetry && (
              <button ref={receiptAction} type="button" className="btn btn-primary btn-sm" onClick={() => void submit(true)}>
                原号重试
              </button>
            )}
            <button ref={canRetry ? undefined : receiptAction} type="button" className="btn btn-quiet btn-sm" onClick={() => {
              store.acknowledge();
              requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
            }}>已核对</button>
          </div>
        </div>
      ) : draft.error && <div role="alert" className="composer-err">{draft.error}</div>}
      {sending && <div role="status" className="composer-hint">正在提交创建请求…</div>}
      <div>
        <small className="muted">{unknown ? "请先核对上方回执" : original ? "Enter 发送" : stopped ? "Enter 创建任务并继续" : "Enter 创建分支并发送"} · Shift+Enter 换行</small>
        <button type="button" className="btn btn-quiet" disabled={sending || !!unknown} onClick={() => {
          setExpanded(false);
          requestAnimationFrame(() => triggerBtn.current?.focus({ preventScroll: true }));
        }}>取消</button>
        <button type="button" className="btn btn-primary"
          disabled={!sending && !unknown && (!idle || !draft.text.trim())}
          aria-disabled={sending || !!unknown || undefined}
          onClick={() => void submit(false)}>
          {sending ? "提交中…" : idle ? (original ? "发送到原会话" : stopped ? "创建任务并继续" : "创建分支并发送") : "等待会话空闲"}
        </button>
      </div>
    </div>
  );
}
