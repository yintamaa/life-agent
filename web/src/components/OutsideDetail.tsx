import { isEnglish, tr } from "@life-agent/language/locale";
import { sendOnEnter } from "../packages/composer";
import { Md } from "../lib/md";
import { Check, Copy, Eye } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { agyRecoveryCommand, readOnlyHint, supports } from "../lib/outsideControl";
import type { SessionOrigin } from "../packages/origin";
import { api, ApiError } from "../api";
import { useTaskDraft } from "../lib/useTaskDraft";
import { outsideKey, activityLine, AGENT_STATE, branchDraftKey, elapsed, type AgentState } from "../lib/agents";
import { RUNTIME_LABEL } from "../lib/task";
import { useNow } from "../lib/useNow";
import type { NativeView, OutsideSession } from "../types";
import { outsideItem } from "./AgentRow";
import { OutsideControl } from "./OutsideControl";
import { StatusMark } from "./StatusMark";
import { EventView, Steps, ToolRow, toItems, toRows } from "./TaskDetail";
import { useTranscript, refreshTranscript, useFollowTail } from "../lib/sessionSync";

/** "终端" / " VS Code ": Latin names get spaces inside Chinese text. */
const spaced = (w: string) => (!isEnglish() && /^[\x00-\x7f]+$/.test(w) ? ` ${w} ` : w);

/** The command that continues the session in another terminal (after quitting the original). */
function resumeCommand(o: OutsideSession): string {
  const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const cli = o.runtime === "agy" ? `agy --conversation ${q(o.session_id)}` : o.runtime === "codex" ? `codex resume ${q(o.session_id)}` : `claude --resume ${q(o.session_id)}`;
  return o.cwd ? `cd ${q(o.cwd)} && ${cli}` : cli;
}

function ResumeLine({ command }: { command: string }) {
  const [copy, setCopy] = useState<"ready" | "done" | "manual">("ready");
  useEffect(() => {
    if (copy !== "done") return;
    const timer = setTimeout(() => setCopy("ready"), 1200);
    return () => clearTimeout(timer);
  }, [copy]);
  return (
    <div className="outside-resume">
      <code title={command}>{command}</code>
      <button type="button" className="btn btn-ghost outside-copy" onClick={async () => {
        try { await navigator.clipboard.writeText(command); setCopy("done"); }
        catch { setCopy("manual"); }
      }}>
        {copy === "done" ? <Check size={13} /> : <Copy size={13} />} {copy === "done" ? tr("已复制") : tr("复制")}
      </button>
      {copy === "manual" && <span role="status">{tr("无法访问剪贴板，请手动复制")}</span>}
    </div>
  );
}

/**
 * A live attachment keeps the original process. Only an explicit branch forks its history.
 */
export function OutsideDetail({ displayTitle, refreshOutside, node, id, session, listed, retryListing, hubUnavailable, onOpen }: {
  onOpen: (id: string) => void;
  displayTitle?: string;
  refreshOutside: () => Promise<void>;
  node: string;
  id: string;
  /** the latest listing (undefined once the session is gone) */
  session?: OutsideSession & SessionOrigin;
  /** the listing has loaded at least once (so a missing session has ended) */
  listed: boolean;
  retryListing?: () => Promise<void>;
  hubUnavailable?: boolean;
}) {
  const key = outsideKey({ node, id });
  const failed = !!retryListing;
  const stopped = session?.state === "stopped";
  const { events, loaded, error } = useTranscript(key, session && (session.state === "working" || session.state === "needs"), stopped);
  const gone = error instanceof ApiError && error.status === 404;
  const err = error && !gone && !failed && !hubUnavailable ? String((error as Error).message ?? error) : "";
  const [retrying, setRetrying] = useState(false);
  async function retry() {
    setRetrying(true);
    try { await Promise.all([(retryListing ?? refreshOutside)(), refreshTranscript(key)]); }
    finally { setRetrying(false); }
  }
  // Keep the header after the session ends.
  const [last, setLast] = useState<OutsideSession | undefined>(session);
  useEffect(() => { if (session) setLast(session); }, [session]);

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
      try {
        const next = await api.outsideNative(node, id, lease, false, controller.signal);
        if (controller.signal.aborted) return;
        if (turn !== next.turn) void refreshOutside();
        turn = next.turn;
        setNative(next);
        if (!document.hidden && (working || turn)) delay = 250;
      } catch { if (!controller.signal.aborted) { void refreshOutside(); delay = 3000; } }
      if (!controller.signal.aborted) timer = setTimeout(read, delay);
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [node, id, lease, working, refreshOutside]);

  const revision = stopped ? session.updated_at : native?.revision;
  useEffect(() => {
    if (revision) void refreshTranscript(key);
  }, [key, revision]);

  const { scroller } = useFollowTail([events, native?.text, native?.tool]);

  // A completed native reply can arrive before its transcript export.
  const lastEvent = events[events.length - 1];
  const exported = !native?.turn && lastEvent?.type === "text" && lastEvent.payload.text?.trim() === native?.text?.trim();
  const rows = useMemo(() => toRows(toItems(events)), [events]);
  const o = session ?? last;
  // Listed again (a node that reconnected) wins over an earlier 404.
  // A slow/failed listing tells us nothing about the original window's
  // controls. In particular it does not mean the window is idle or read-only.
  const ended = !session && !failed && !hubUnavailable && listed;
  const waiting = !session && !ended;
  const st: AgentState = ended ? "stopped" : (o?.state ?? "idle");
  const live = !hubUnavailable && !failed && (st === "working" || st === "needs");
  const owner = session?.managedBy;
  // Old links and native approval cards still open the original transcript.
  // Never join a mirror just to stop a task that the workbench already owns.
  const control = session?.control;
  const showControls = control && (!stopped || agyACP) &&
    (!owner || !session.mirrored || control.lease || control.reconnect);
  const readOnly = session && readOnlyHint(session, opened.current.channel);
  const recoveryCommand = session && agyRecoveryCommand(session);
  const item = o ? outsideItem(o) : undefined;
  const now = useNow(live && !!o?.turn_at);

  return (
    <section className="task-detail" aria-label={o?.title ?? tr("外部会话")}>
      <header className="thread-head task-head task-conversation">
        <div className="thread-title">
          <span className="thread-name">{displayTitle ?? item?.title ?? tr("外部会话")}</span>
          <span className="thread-meta task-meta">
            {hubUnavailable || failed || waiting
              ? <span className="task-pill">{hubUnavailable || failed ? tr("状态未知") : tr("加载中…")}</span>
              : <span className={`task-pill tone-${AGENT_STATE[st].tone}`}>{ended ? tr("已结束") : AGENT_STATE[st].label}</span>}
            {o && <span className="task-chip">{RUNTIME_LABEL[o.runtime] ?? o.runtime}</span>}
            {o && <span className="task-chip">{o.where}</span>}
            <span className="task-chip">{node}</span>
          </span>
        </div>
        <div className="thread-actions">
          {owner && <button type="button" className="btn btn-ghost" onClick={() => onOpen(owner)}>{tr("查看任务")}</button>}
        </div>
      </header>
      {o?.cwd && (
        <div className="task-workdir is-static" title={o.cwd}><span>{o.cwd}</span></div>
      )}

      <div className="thread-body task-body" ref={scroller}>
        {err && <div className="tl-error">{tr("读不到这个会话的记录：")}{err}
          <button className="btn btn-quiet" disabled={retrying} onClick={() => void retry()}>{retrying ? tr("加载中…") : tr("重试")}</button>
        </div>}
        {!err && !native?.text && rows.length === 0 && (!failed || hubUnavailable) && <div className="thread-empty">
          {hubUnavailable ? tr("连接恢复后会自动更新会话。") : loaded && !waiting ? tr("这个会话还没有记录") : tr("加载中…")}
        </div>}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && live} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} /> : <EventView ev={r.it.ev} session={key} />}
          </Fragment>
        ))}
        {native?.text && !exported && <div className="native-stream" key={native.item}><Md text={native.text}/></div>}
        {native?.failure && <div role="alert" className="tl-error">{native.failure}</div>}
      </div>

      {live && o && (
        <div className={`run-bar is-${st}`} role="status">
          <StatusMark state={st} />
          <span className="run-bar-what">{native?.tool || activityLine(st, item?.activity)}</span>
          {o.turn_at && <span className="run-bar-time">{tr("已运行")} {elapsed(o.turn_at, now)}</span>}
        </div>
      )}
      {showControls && <OutsideControl stale={hubUnavailable || failed}
        settingsRevision={native?.settings_revision} sequence={lastEvent?.seq ?? 0} opened={opened} queued={native?.queued} session={session} refreshOutside={refreshOutside} />}
      {session && !agyACP && <BranchOrResume session={session} onOpen={onOpen} />}
      {hubUnavailable ? null
        : failed ? <div className="outside-foot">
          <span className="outside-foot-text">{tr("未能更新会话列表，请重试。")}</span>
          <button className="btn btn-quiet" disabled={retrying} onClick={() => void retry()}>{retrying ? tr("加载中…") : tr("重试")}</button>
        </div> : waiting ? null
        : owner && !showControls ? <div className="outside-foot">{tr("本轮由工作台执行，点「查看任务」可停止本轮。")}</div>
        : (!session?.control || (stopped && !agyACP)) && <div className="outside-foot">
        <Eye size={14} className="outside-foot-icon" aria-hidden />
        <span className="outside-foot-text">
          {ended ? tr("会话已移出列表或节点已离线。")
            : stopped ? tr("仅显示已保存的记录。用下方命令可在原机器上继续原会话。")
            : readOnly ? readOnly
            : st === "needs" ? tr("这条会话正在等你确认。请回到电脑上的{0}处理。", spaced(o?.where || tr("原窗口")))
            : tr("这里仅能查看这条会话。要继续对话，请回到电脑上的{0}。", spaced(o?.where || tr("原窗口")).trimEnd())}
        </span>
        {recoveryCommand && (
          <details className="outside-help">
            <summary>{tr("如何接入")}</summary>
            {!session?.control_reason && <div>{tr("如果空闲后才断开，可能是旧版节点。等所有任务结束后完整重启小刺，保留原终端，再打开这条会话。")}</div>}
            {tr("如果终端尚未配对，等本轮结束后退出 agy。在已接入小刺的新终端进入原目录，用下方命令继续同一会话。")}
            <ResumeLine key={recoveryCommand} command={recoveryCommand} />
            {tr("首次设置终端时，在小刺安装目录运行 bin/lifeagent agy-shell --help 查看步骤。")}
          </details>
        )}
        {o && stopped && <ResumeLine key={o.id} command={resumeCommand(o)} />}
      </div>}
    </section>
  );
}

function BranchOrResume({ session, onOpen }: { session: OutsideSession; onOpen: (id: string) => void }) {
  const { text, edit, send, busy, error } = useTaskDraft(branchDraftKey(session));
  const [expanded, setExpanded] = useState(!!text);
  const editor = useRef<HTMLTextAreaElement>(null);
  const stopped = session.state === "stopped";
  const original = session.runtime === "agy";
  const idle = original ? stopped && !!session.resume_original : session.state === "idle" || stopped;
  if (!expanded) return idle ? (
    <div className="takeover">
      <button className={stopped ? "btn btn-primary" : "btn btn-quiet btn-sm"} onClick={() => setExpanded(true)}>{original ? tr("继续原会话") : stopped ? tr("从历史继续") : tr("创建分支")}{text && " " + tr("· 草稿")}</button>
    </div>
  ) : null;

  function submit() {
    const instruction = text.trim();
    if (!instruction || busy || !idle) return;
    void send(key => api.createTask({
      node: session.node, outside_id: session.id, resume_original: original || undefined, instruction,
      title: (original ? tr("续聊 ·") + " " : tr("分支 ·") + " ") + (session.title || instruction.slice(0, 32)),
    }, key), task => { if (editor.current?.isConnected) onOpen(task.id); });
  }

  return (
    <div className="takeover">
      <label htmlFor="fork-input">{original ? tr("新消息会写入原 agy 会话。请保持原窗口关闭，执行遵循本机权限设置。") : tr("新任务会继承历史并共用工作目录。后续消息只发到分支，请避免同时修改相同文件。")}</label>
      <textarea id="fork-input" ref={editor} autoFocus
        onKeyDown={e => { sendOnEnter(e, submit); }} rows={2} disabled={busy} value={text}
        placeholder={tr("接下来要做什么？")} title={tr("Enter 发送，Shift+Enter 换行")} onChange={(e) => edit(e.target.value)} />
      {error && <div role="alert" className="composer-err">{error}</div>}
      <div>
        <small className="muted">{original ? tr("Enter 发送") : stopped ? tr("Enter 创建任务并继续") : tr("Enter 创建分支并发送")} {tr("· Shift+Enter 换行")}</small>
        <button className="btn btn-quiet" disabled={busy} onClick={() => setExpanded(false)}>{text ? tr("收起") : tr("取消")}</button>
        <button className="btn btn-primary" disabled={busy || !idle || !text.trim()} onClick={submit}>
          {busy ? tr("提交中…") : idle ? (original ? tr("发送到原会话") : stopped ? tr("创建任务并继续") : tr("创建分支并发送")) : tr("等待会话空闲")}
        </button>
      </div>
    </div>
  );
}
