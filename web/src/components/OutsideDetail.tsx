import {
  RecoveryBanner,
  createBoundedDraftStore,
  describeFailure,
  shouldKeepOpKey,
  useRecoveryFocus,
} from "../packages/controls";
import { sendOnEnter } from "../packages/composer";
import { Md } from "../lib/md";
import { Check, Copy, Eye } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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

type BranchState = {
  text: string;
  opText: string;
  key: string;
  revision: number;
  status: "idle" | "uncertain" | "replay502";
  error: string;
  expanded: boolean;
};

const EMPTY_BRANCH: BranchState = { text: "", opText: "", key: "", revision: 0, status: "idle", error: "", expanded: false };
const branchDrafts = createBoundedDraftStore<BranchState>(50, v => v.status !== "idle");

/**
 * Live view of a session started elsewhere. A takeover forks its history.
 */
export function OutsideDetail({ displayTitle, hubBanner, refreshOutside, node, id, session, listed, version, onOpen, onBrowseSessions }: {
  onOpen: (id: string) => void;
  onBrowseSessions?: () => void;
  displayTitle?: string;
  hubBanner?: ReactNode;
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
  const [retrying, setRetrying] = useState(false);
  const lastSeq = useRef(0);
  // One read at a time: a poll tick while a slow read is out waits for it instead of discarding it.
  const inflight = useRef<Promise<boolean> | null>(null);
  const readSeq = useRef(0);
  const key = `${node}:${id}`;
  const current = useRef(key);
  const scroller = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const stick = useRef(true);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Keep the header after the session ends.
  const [last, setLast] = useState<OutsideSession | undefined>(session);
  useEffect(() => { if (session) setLast(session); }, [session]);

  const recoveryRef = useRecoveryFocus(!!err, () => [titleRef.current]);

  useEffect(() => {
    current.current = key;
    lastSeq.current = 0;
    readSeq.current++;
    inflight.current = null;
    setEvents([]); setErr(""); setGone(false); setLoaded(false); setRetrying(false); setLast(session);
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

  const loadOutsideEvents = useCallback((force = false): Promise<boolean> => {
    const k = key;
    if (!force && inflight.current) return inflight.current;
    const seq = ++readSeq.current;
    const p = (async () => {
      try {
        for (let page = 0; page < 20; page++) {
          const evs = await api.outsideEvents(node, id, lastSeq.current);
          if (!mounted.current || current.current !== k || seq !== readSeq.current) return false;
          if (evs.length) {
            const fresh = evs.filter((e) => e.seq > lastSeq.current);
            if (fresh.length) {
              lastSeq.current = fresh[fresh.length - 1].seq;
              setEvents((prev) => [...prev, ...fresh]);
            }
          }
          if (evs.length < 500) break;
        }
        if (!mounted.current || current.current !== k || seq !== readSeq.current) return false;
        setLoaded(true); setErr(""); setGone(false);
        return true;
      } catch (e) {
        if (!mounted.current || current.current !== k || seq !== readSeq.current) return false;
        setLoaded(true);
        if (e instanceof ApiError && e.status === 404) { setGone(true); setErr(""); }
        else setErr(describeFailure(e));
        return false;
      }
    })().finally(() => { if (inflight.current === p) inflight.current = null; });
    inflight.current = p;
    return p;
  }, [key, node, id]);

  const retryEvents = useCallback(() => {
    if (retrying) return;
    setRetrying(true);
    let settled = false;
    const release = () => {
      if (settled || !mounted.current) return;
      settled = true;
      setRetrying(false);
    };
    const guard = setTimeout(release, 15_000);
    void Promise.allSettled([loadOutsideEvents(true), refreshOutside()]).finally(() => {
      clearTimeout(guard);
      release();
    });
  }, [retrying, loadOutsideEvents, refreshOutside]);

  const stopped = session?.state === "stopped";
  const revision = stopped && !err && !gone ? session.updated_at : version;
  useEffect(() => {
    void loadOutsideEvents();
  }, [loadOutsideEvents, revision, native?.revision]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events, native?.text, native?.tool]);

  // A completed native reply can arrive before its transcript export.
  const lastEvent = events[events.length - 1];
  const exported = !native?.turn && lastEvent?.type === "text" && lastEvent.payload.text?.trim() === native?.text?.trim();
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
          <span className="thread-name" ref={titleRef}>{displayTitle ?? item?.title ?? id}</span>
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

      {(hubBanner || err) && (
        <div className="detail-recovery-slot">
          {hubBanner}
          {err && (
            <RecoveryBanner
              bannerRef={recoveryRef}
              compact
              title={rows.length ? "会话记录未能刷新，仍显示上次结果" : "读不到这个会话的记录"}
              detail={err}
              retrying={retrying}
              onRetry={retryEvents}
            />
          )}
        </div>
      )}

      <div className="thread-body task-body" ref={scroller}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {!native?.text && rows.length === 0 && (
          <div className="thread-empty">{err ? "未能加载会话记录，请点上方重试" : loaded ? "这个会话还没有记录" : "加载中…"}</div>
        )}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && live} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} /> : <EventView ev={r.it.ev} />}
          </Fragment>
        ))}
        {native?.text && !exported && <div className="native-stream" key={native.item}><Md text={native.text}/></div>}
        {native?.failure && <div role="alert" className="tl-error">{native.failure}</div>}
      </div>

      {live && o && (
        <div className={`run-bar is-${st}`} role="status">
          <StatusMark state={st} />
          <span className="run-bar-what">{native?.tool || activityLine(st, item?.activity)}</span>
          {o.turn_at && <span className="run-bar-time">已运行 {elapsed(o.turn_at, now)}</span>}
        </div>
      )}
      {session?.control && (!stopped || agyACP) && <OutsideControl settingsRevision={native?.settings_revision} sequence={lastEvent?.seq ?? 0} opened={opened} queued={native?.queued} session={session} refreshOutside={refreshOutside} />}
      {session && !agyACP && <BranchOrResume session={session} onOpen={onOpen} onBrowseSessions={onBrowseSessions} />}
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

function BranchOrResume({ session, onOpen, onBrowseSessions }: { session: OutsideSession; onOpen: (id: string) => void; onBrowseSessions?: () => void }) {
  const stopped = session.state === "stopped";
  const original = session.runtime === "agy";
  const idle = original ? stopped && !!session.resume_original : session.state === "idle" || stopped;
  const storeKey = JSON.stringify([session.node, session.id, original ? "resume" : "branch"]);
  useSyncExternalStore(branchDrafts.subscribe, branchDrafts.version);
  const state = branchDrafts.get(storeKey) ?? EMPTY_BRANCH;
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const update = (patch: Partial<BranchState>) => {
    const cur = branchDrafts.get(storeKey) ?? EMPTY_BRANCH;
    const next: BranchState = { ...cur, ...patch };
    if (!next.text && next.status === "idle" && !next.error && !next.expanded) branchDrafts.delete(storeKey);
    else branchDrafts.set(storeKey, next);
  };

  const expanded = state.expanded || state.status !== "idle" || !!state.text;

  if (!expanded) return idle ? (
    <div className="takeover">
      <button className={stopped ? "btn btn-primary" : "btn btn-quiet btn-sm"} onClick={() => {
        update({ expanded: true });
        if (typeof matchMedia !== "function" || !matchMedia("(pointer: coarse)").matches) {
          requestAnimationFrame(() => inputRef.current?.focus());
        }
      }}>{original ? "继续原会话" : stopped ? "从历史继续" : "创建分支"}</button>
    </div>
  ) : null;

  async function submit(rotateKey = false) {
    const cur = branchDrafts.get(storeKey) ?? EMPTY_BRANCH;
    const instruction = cur.text.trim();
    if (!instruction || busy || !idle) return;
    if (cur.status === "replay502" && !rotateKey) return;
    const reuseSameKey = !rotateKey && !!cur.key && cur.opText === instruction;
    const opKey = reuseSameKey ? cur.key : newOpKey();
    const submittedRev = cur.revision;
    update({ key: opKey, opText: instruction, expanded: true });
    setBusy(true);
    try {
      const task = await api.createTask({
        node: session.node, outside_id: session.id, resume_original: original || undefined, instruction,
        title: (original ? "续聊 · " : "分支 · ") + (session.title || instruction.slice(0, 32)),
      }, opKey);
      const latest = branchDrafts.get(storeKey);
      if (!latest || latest.revision === submittedRev) branchDrafts.delete(storeKey);
      else update({ key: "", opText: "", status: "idle", error: "" });
      onOpen(task.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 502) {
        update({
          key: opKey,
          opText: instruction,
          status: "replay502",
          error: describeFailure(e),
          expanded: true,
        });
      } else if (shouldKeepOpKey(e)) {
        update({
          key: opKey,
          opText: instruction,
          status: "uncertain",
          error: describeFailure(e),
          expanded: true,
        });
      } else {
        update({
          key: "",
          opText: "",
          status: "idle",
          error: describeFailure(e),
          expanded: true,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const locked502 = state.status === "replay502";

  return (
    <div className="takeover">
      <label htmlFor="fork-input">{original ? "新消息会写入原 agy 会话。请保持原窗口关闭，执行遵循本机权限设置。" : "新任务会继承历史并共用工作目录。后续消息只发到分支，请避免同时修改相同文件。"}</label>
      <textarea ref={inputRef} id="fork-input"
        onKeyDown={e => { sendOnEnter(e, () => { if (!locked502) void submit(false); }); }} rows={2} disabled={busy} value={state.text}
        placeholder="接下来要做什么？" title="Enter 发送，Shift+Enter 换行"
        onChange={(e) => {
          const nextText = e.target.value;
          update({
            text: nextText,
            revision: state.revision + 1,
            error: state.status === "idle" ? "" : state.error,
          });
        }} />
      {state.status === "replay502" ? (
        <RecoveryBanner
          compact
          title="服务端可能已创建任务但启动失败（HTTP 502）"
          detail={`${state.error}。沿用原编号会持续返回 502，请先查看会话列表核对是否已生成任务`}
          retryLabel={onBrowseSessions ? "查看会话列表" : undefined}
          onRetry={onBrowseSessions}
          secondary={{
            label: "确认未创建，用新编号重试",
            disabled: busy || !idle || !state.text.trim(),
            onClick: () => { void submit(true); },
          }}
        />
      ) : state.status === "uncertain" ? (
        <RecoveryBanner
          compact
          title="创建结果未确认，草稿与原请求号已保留"
          detail={`${state.error}。重试将复用同一请求号，避免重复创建`}
          retryLabel="用原编号重试"
          retrying={busy}
          onRetry={() => { void submit(false); }}
        />
      ) : state.error && <div role="alert" className="composer-err">{state.error}</div>}
      <div>
        <small className="muted">{original ? "Enter 发送" : stopped ? "Enter 创建任务并继续" : "Enter 创建分支并发送"} · Shift+Enter 换行</small>
        <button className="btn btn-quiet" disabled={busy} onClick={() => update({ expanded: false })}>收起</button>
        <button className="btn btn-primary" disabled={busy || !idle || !state.text.trim() || locked502} onClick={() => { void submit(false); }}>
          {busy ? "提交中…" : !idle ? "等待会话空闲" : state.status === "uncertain" && state.opText === state.text.trim() ? "用原编号重试" : original ? "发送到原会话" : stopped ? "创建任务并继续" : "创建分支并发送"}
        </button>
      </div>
    </div>
  );
}
