import { Check, Copy, Eye } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { activityLine, AGENT_STATE, elapsed, type AgentState } from "../lib/agents";
import { RUNTIME_LABEL } from "../lib/task";
import { useNow } from "../lib/useNow";
import type { OutsideSession, TaskEvent } from "../types";
import { outsideItem } from "./AgentRow";
import { StatusMark } from "./StatusMark";
import { EventView, Steps, ToolRow, toItems, toRows } from "./TaskDetail";

/** "终端" / " VS Code ": Latin names get spaces inside Chinese text. */
const spaced = (w: string) => (/^[\x00-\x7f]+$/.test(w) ? ` ${w} ` : w);

/** The command that continues the session in another terminal (after quitting the original). */
function resumeCommand(o: OutsideSession): string {
  const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const cli = o.runtime === "codex" ? `codex resume ${q(o.session_id)}` : `claude --resume ${q(o.session_id)}`;
  return `cd ${q(o.cwd)} && ${cli}`;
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
 * A session the user runs themselves, read-only: what it said and did, read
 * live from its machine. Answering, stopping and typing happen where it runs.
 */
export function OutsideDetail({ node, id, session, listed, version }: {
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
  }, [key, node, id, version]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events]);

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
          <span className="thread-name">{item?.title ?? id}</span>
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
        {!err && rows.length === 0 && <div className="thread-empty">{loaded ? "这个会话还没有记录" : "加载中…"}</div>}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && live} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} /> : <EventView ev={r.it.ev} />}
          </Fragment>
        ))}
      </div>

      {live && o && (
        <div className={`run-bar is-${st}`} role="status">
          <StatusMark state={st} />
          <span className="run-bar-what">{activityLine(st, item?.activity)}</span>
          {o.turn_at && <span className="run-bar-time">已运行 {elapsed(o.turn_at, now)}</span>}
        </div>
      )}
      <div className="outside-foot">
        <Eye size={14} className="outside-foot-icon" aria-hidden />
        <span className="outside-foot-text">
          {ended ? "这个会话已经结束。"
            : st === "needs" ? `它在${spaced(o?.where ?? "原窗口")}里等你确认，到那里处理。这里只能看。`
            : `这个会话在你的${spaced(o?.where ?? "终端")}里运行，这里只能看；要接着聊，回到那里。`}
          {o && !live && " 想换个终端接着聊，先退出原来的进程，再执行："}
        </span>
        {o && !live && (
          <span className="outside-resume">
            <code>{resumeCommand(o)}</code>
            <CopyButton text={resumeCommand(o)} label="复制" />
          </span>
        )}
      </div>
    </section>
  );
}
