import { AlertTriangle, AtSign, ChevronRight, ClipboardList, Loader, Send, ShieldAlert, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isMock, subscribe } from "../api";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { greeting, readMood } from "../hedgehog/mood";
import { PlatformMark } from "../platform";
import { listTime, relTime } from "../lib/time";
import { isLead, RUNTIME_LABEL, TEAM_PHASE } from "../lib/task";
import { Avatar } from "./Avatar";
import { AgentRow, SessionHistory, outsideItem, taskItem } from "./AgentRow";
import { PushControl } from "./PushControl";
import { sourceHealth, waitingForPhone } from "./SourceStrip";
import type { Approval, Conversation, Counts, Note, OutsideSession, Source, Task } from "../types";

/**
 * 今天：打开就回答「现在有什么要我管」。
 * 小刺的表情是全局状态的一句话总结；下面左列是需要你动手的事（审批、失败、要看的消息），
 * 右列是 Agent 正在做的事和各渠道的健康。
 */
export function HomePage({ counts, onCounts, onOpenConversation, onOpenTask, onPeek, agentTitles = {}, onNavigate, tasks, tasksState, onRefreshTasks, outside = [] }: {
  counts: Counts | null;
  /** Open tasks, fetched once by App (shared with the rail's mood). */
  tasks: Task[];
  tasksState: "loading" | "ok" | "off" | "error";
  /** sessions you run yourself; the busy ones are listed with the agents */
  outside?: OutsideSession[];
  onRefreshTasks: () => void;
  onCounts: (c: Counts) => void;
  onOpenConversation: (c: Conversation) => void;
  onOpenTask: (id: string) => void;
  /** open an agent's live session in the side panel */
  onPeek: (id: string) => void;
  agentTitles?: Record<string, string>;
  onNavigate: (route: string) => void;
}) {
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [notes, setNotes] = useState<Note[]>([]); // 小刺's notes waiting for the user
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);
  const [needs, setNeeds] = useState<Conversation[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [approvalsOff, setApprovalsOff] = useState(false);
  // Which feeds failed on the last load: an empty list is only "nothing to do" when it loaded.
  const [failedFeeds, setFailedFeeds] = useState<{ needs: boolean; work: boolean; sources: boolean }>({ needs: false, work: false, sources: false });
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(() => {
    return Promise.allSettled([
      api.counts().then(onCounts),
      api.conversations("needs").then(setNeeds),
      api.sources().then(setSources),
      api.approvals(true).then((a) => setApprovals(a.filter((x) => x.status === "pending"))),
      api.assistant().then((s) => setNotes(s.notes.filter((n) => n.state === "needs_user"))).catch(() => setNotes([])),
    ]).then((rs) => {
      // 503 is the hub saying "agent orchestration is off"; any other failure is just a failed load.
      const off = rs[3].status === "rejected" && rs[3].reason instanceof ApiError && rs[3].reason.status === 503;
      setApprovalsOff(off);
      setFailedFeeds({ needs: rs[1].status === "rejected", work: rs[3].status === "rejected" && !off, sources: rs[2].status === "rejected" });
      setLoaded(true);
    });
  }, [onCounts]);

  const refresh = useRef(load);
  refresh.current = load;
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => refresh.current(), 500); });
    // App refreshes the task list on SSE and every 30 s; mock mode has no SSE, so poll here too.
    const poll = setInterval(() => { refresh.current(); if (isMock()) onRefreshTasks(); }, isMock() ? 5_000 : 30_000);
    return () => { clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [load]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(""), 4000);
    return () => clearTimeout(t);
  }, [note]);

  const decide = (a: Approval, allow: boolean) => {
    setBusy((b) => ({ ...b, [a.id]: true }));
    api.decide(a.id, allow)
      .then((r) => {
        if (r.conflict === "already") setNote("这条已在其他设备上处理了");
        else if (r.conflict === "expired") setNote("Agent 已不再等待这条审批");
        else setNote(allow ? "已允许" : "已拒绝");
      })
      .catch((e) => setNote(`操作失败：${(e as Error).message}`))
      .finally(() => { setBusy((b) => ({ ...b, [a.id]: false })); refresh.current(); onRefreshTasks(); });
  };

  const agentOff = approvalsOff || tasksState === "off";
  const workFailed = failedFeeds.work || tasksState === "error";
  const failed = tasks.filter((t) => t.status === "failed");
  const planReady = tasks.filter((t) => isLead(t) && t.team?.phase === "plan_ready" && t.status !== "failed");
  const working = tasks.filter((t) => (t.status === "running" || t.status === "queued" || t.status === "waiting_approval") && t.team?.role !== "main");
  const busyOutside = outside.filter((o) => o.state === "working" || o.state === "needs");
  const idleOutside = outside.filter((o) => o.state === "idle");
  // On a phone the rail is hidden: your idle sessions unfold here.
  const [showIdle, setShowIdle] = useState(false);
  const errors = sources.filter((s) => s.state === "error");
  const hour = new Date().getHours();
  const read = readMood({
    approvals: approvals.length || (counts?.approvals ?? 0),
    plans: planReady.length,
    notes: notes.length,
    failed: failed.length,
    running: working.length + busyOutside.filter((o) => o.state === "working").length,
    needs: counts?.needs ?? needs.length,
    mentions: counts?.mention ?? 0,
    sourceErrors: errors.map((s) => s.name),
    hour,
  });
  // The needs list is capped at 50; the counter is the real total.
  const needsTotal = Math.max(counts?.needs ?? 0, needs.length);
  const askCount = approvals.length + notes.length + failed.length + planReady.length + needsTotal;
  const loadFailed = failedFeeds.needs || workFailed;
  const sh = failedFeeds.sources ? { health: "off" as const, label: "渠道状态未知" } : sourceHealth(sources);

  return (
    <div className="page home">
      <div className="home-scroll">
        <section className="home-stage" aria-live="polite">
          <Hedgehog mood={read.mood} size={96} label={read.label} className="home-hh" />
          <div className="home-stage-text">
            <div className="home-greet">
              {greeting(hour)}
              {isMock() && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}
            </div>
            <h1 className="home-headline">{!loaded ? "小刺正在看一圈…" : loadFailed && askCount === 0 ? "有些数据没拉下来，稍后再看" : read.headline}</h1>
            <div className="home-facts">
              <button className={`fact${(counts?.approvals ?? 0) > 0 ? " is-warn" : ""}`} onClick={() => onNavigate("todo?f=approvals")}>
                <ShieldAlert size={13} /> 审批 <b>{counts?.approvals ?? 0}</b>
              </button>
              <button className="fact" onClick={() => onNavigate("messages")}>
                需要看 <b>{counts?.needs ?? 0}</b>
              </button>
              <button className="fact" onClick={() => onNavigate("todo")}>
                <Loader size={13} /> 进行中 <b>{working.length}</b>
              </button>
              <span className={`fact is-static health-${sh.health}`}><span className="status-dot" aria-hidden /> {sh.label}</span>
            </div>
            <form className="home-ask" onSubmit={(e) => {
              e.preventDefault();
              const t = ask.trim();
              if (!t || asking) return;
              setAsking(true);
              api.ask(t).then(() => { setAsk(""); onNavigate("xiaoci"); }).catch((err) => setNote(`小刺没收到：${(err as Error).message}`)).finally(() => setAsking(false));
            }}>
              <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="让小刺去办点什么…" aria-label="让小刺去办" />
              <button className="btn btn-primary" disabled={!ask.trim() || asking} aria-label="交给小刺"><Send size={14} /></button>
            </form>
          </div>
        </section>

        {note && <div className="notice home-note" role="status">{note}</div>}

        <div className="home-grid">
          <section className="home-col" aria-labelledby="h-asks">
            <h2 className="home-h2" id="h-asks">需要你 {askCount > 0 && <span className="home-h2-count">{askCount}</span>}</h2>
            {loadFailed && <div className="home-empty is-error">{failedFeeds.needs ? "消息" : "Agent 任务"}没加载出来，下面的列表可能不全</div>}
            {askCount === 0 ? (
              !loadFailed && <div className="home-empty">{loaded ? "没有要你处理的事，小刺先替你看着" : "加载中…"}</div>
            ) : (
              <ul className="ask-list">
                {approvals.map((a) => (
                  <li key={a.id} className="ask ask-approval">
                    <div className="ask-head">
                      <ShieldAlert size={15} className="ask-icon tone-warn" />
                      <span className="ask-title">
                        <b className="ask-kind">{a.tool}</b><span className="ask-kind">等你批准</span>
                        {a.task_title && <button className="ask-link" onClick={() => onOpenTask(a.task_id)}> · {a.task_title}</button>}
                      </span>
                      <span className="ask-time">{relTime(a.created_at)}</span>
                    </div>
                    {a.input && <code className="ask-code">{a.input}</code>}
                    <div className="ask-actions">
                      <button className="btn btn-allow" disabled={busy[a.id]} onClick={() => decide(a, true)}>允许</button>
                      <button className="btn btn-ghost" disabled={busy[a.id]} onClick={() => decide(a, false)}>拒绝</button>
                      <button className="btn btn-quiet" onClick={() => onOpenTask(a.task_id)}>看上下文 <ChevronRight size={13} /></button>
                    </div>
                  </li>
                ))}
                {notes.map((n) => (
                  <li key={n.id}>
                    <button className="ask ask-row" onClick={() => onNavigate("xiaoci")}>
                      <ClipboardList size={15} className="ask-icon tone-warn" />
                      <span className="ask-main">
                        <span className="ask-title"><b className="ask-kind">便签等你拍板</b> · {n.title}</span>
                        {n.reason && <span className="ask-sub">{n.reason}</span>}
                      </span>
                      <span className="ask-time">{relTime(n.updated_at)}</span>
                    </button>
                  </li>
                ))}
                {planReady.map((t) => (
                  <li key={t.id}>
                    <button className="ask ask-row" onClick={() => onOpenTask(t.id)}>
                      <Users size={15} className="ask-icon tone-warn" />
                      <span className="ask-title"><b className="ask-kind">团队计划待确认</b> · {t.title}</span>
                      <span className="ask-time">{relTime(t.updated_at)}</span>
                    </button>
                  </li>
                ))}
                {failed.map((t) => (
                  <li key={t.id}>
                    <button className="ask ask-row" onClick={() => onOpenTask(t.id)}>
                      <AlertTriangle size={15} className="ask-icon tone-err" />
                      <span className="ask-title"><b className="ask-kind">任务失败</b> · {t.title}</span>
                      <span className="ask-time">{relTime(t.updated_at)}</span>
                    </button>
                  </li>
                ))}
                {needs.slice(0, 8).map((c) => (
                  <li key={c.id}>
                    <button className="ask ask-row ask-conv" onClick={() => onOpenConversation(c)}>
                      <Avatar title={c.title} src={c.avatar} platform={c.platform} size={30} />
                      <span className="ask-main">
                        <span className="ask-title">
                          <b>{c.title}</b>
                          {c.mentions > 0 && <span className="conv-at"><AtSign size={11} strokeWidth={2.4} />我</span>}
                        </span>
                        <span className="ask-sub">{c.kind === "group" && c.last_sender ? `${c.last_sender}：` : ""}{c.last_preview}</span>
                      </span>
                      <span className="ask-time">{listTime(c.last_message_at)}</span>
                    </button>
                  </li>
                ))}
                {needsTotal > Math.min(needs.length, 8) && (
                  <li><button className="ask-more" onClick={() => onNavigate("messages")}>还有 {needsTotal - Math.min(needs.length, 8)} 条，去消息里看 <ChevronRight size={13} /></button></li>
                )}
              </ul>
            )}
          </section>

          <aside className="home-col home-side">
            <section aria-labelledby="h-work">
              <h2 className="home-h2" id="h-work">Agent 在做</h2>
              {agentOff ? <div className="home-empty">还没有启用 Agent 协同</div>
                : workFailed && working.length === 0 && busyOutside.length === 0 ? <div className="home-empty is-error">任务列表没加载出来</div>
                : working.length === 0 && busyOutside.length === 0 && idleOutside.length === 0 ? <div className="home-empty">Agent 们都闲着</div>
                : (
                  <ul className="work-list">
                    {working.map((t) => {
                      const a = taskItem(t, agentTitles);
                      if (isLead(t) && t.team?.phase) a.fallback = TEAM_PHASE[t.team.phase].label;
                      a.meta = [a.meta, RUNTIME_LABEL[t.runtime] ?? t.runtime].filter(Boolean).join(" · ");
                      return <li key={t.id}><AgentRow a={a} onOpen={onPeek} /></li>;
                    })}
                    {busyOutside.map((o) => {
                      const a = outsideItem(o);
                      return <li key={a.id}><AgentRow a={a} onOpen={onPeek} /></li>;
                    })}
                    {working.length === 0 && busyOutside.length === 0 && <li className="home-empty">Agent 们都闲着</li>}
                    {idleOutside.length > 0 && (
                      <li>
                        <button className="ask-more" onClick={() => setShowIdle((v) => !v)} aria-expanded={showIdle}>
                          {showIdle ? "收起" : `你开的会话还有 ${idleOutside.length} 个空闲`} <ChevronRight size={13} className={`nav-chev${showIdle ? " is-open" : ""}`} />
                        </button>
                      </li>
                    )}
                    {showIdle && idleOutside.map((o) => {
                      const a = outsideItem(o);
                      return <li key={a.id}><AgentRow a={a} onOpen={onPeek} /></li>;
                    })}
                  </ul>
                )}
              <SessionHistory outside={outside} onOpen={onPeek} />
            </section>

            <section aria-labelledby="h-src">
              <h2 className="home-h2" id="h-src">渠道</h2>
              {failedFeeds.sources && <div className="home-empty is-error">渠道状态没刷新出来{sources.length ? "，下面是上次的结果" : ""}</div>}
              {sources.length === 0 ? (!failedFeeds.sources && <div className="home-empty">还没有配置渠道</div>) : (
                <ul className="src-list">
                  {[...sources].sort((a, b) => Number(b.state === "error") - Number(a.state === "error")).map((s) => (
                    <li key={s.id} className={`src-row state-${s.state}${waitingForPhone(s) ? " is-waiting" : ""}`} title={s.state === "error" ? s.error : undefined}>
                      <PlatformMark platform={s.platform} size={14} />
                      <span className="src-name">{s.name}</span>
                      <span className="src-sub">{s.state === "error" ? "连不上" : s.state === "disabled" ? "未启用" : waitingForPhone(s) ? "等手机连上" : relTime(s.last_sync_at)}</span>
                      <span className="source-dot" />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="h-dev">
              <h2 className="home-h2" id="h-dev">这台设备</h2>
              <PushControl showUnsupported />
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
