import { tr, locale } from "@life-agent/language/locale";
import { isAndroidApp, isIOSApp } from "../lib/push";
import { StartHere } from "../packages/onboarding";
import { deskPreview } from "../lib/deskPreview";
import { ActivityDrawer, Overview, DeskActions } from "../packages/desk";
import { Plus, Sun } from "lucide-react";
import { useSessionDraft } from "../lib/useSessionDraft";
import { useNewDrafts } from "../lib/useTaskDraft";
import { phoneMenu } from "../packages/phone";
import { composerKeyDown, composerHints, queueKey } from "../packages/composer";
import { useAssistantStop } from "./useAssistantStop";
import { AppearancePicker } from "../packages/appearance";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { InboxPriorities } from "./InboxPriorities";
import { dailySummary, prepareDraft, type Brief, type Item } from "../packages/priority";
import { AlertTriangle, AtSign, ChevronRight, ClipboardList, ArrowUp, ArrowUpRight, Inbox, Activity, Sparkles, Users, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, subscribe } from "../api";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { greeting, readMood } from "../hedgehog/mood";
import { PlatformMark } from "../platform";
import { listTime, relTime } from "../lib/time";
import { isLead } from "../lib/task";
import { messagePreview } from "./FeishuContent";
import { Avatar } from "./Avatar";
import { AgentRow } from "./AgentRow";
import type { Sessions } from "./useSessions";
import type { SessionFilter } from "../lib/sessionList";
import { PushControl } from "./PushControl";
import { sourceHealth, waitingForPhone } from "./SourceStrip";
import type { AssistantState, Approval, Conversation, Counts, Note, Source, Task } from "../types";

const submission = assistantSubmissions.today;

/**
 * 今天：打开就回答「现在有什么要我管」。
 * 小刺的表情是全局状态的一句话总结；下面左列是需要你动手的事（审批、失败、要看的消息），
 * 右列是 Agent 正在做的事和各渠道的健康。
 */
export function HomePage({ emptyNodes, onPreview, counts, onCounts, onOpenConversation, onOpenTask, onPeek, onSessions, onNavigate, tasks, tasksState, onRefreshTasks, sessions }: {
  emptyNodes: boolean;
  onPreview: (id: string) => void;
  counts: Counts | null;
  /** Open tasks, fetched once by App (shared with the rail's mood). */
  tasks: Task[];
  tasksState: "loading" | "ok" | "off" | "error";
  sessions: Sessions;
  onSessions: (filter: SessionFilter) => void;
  onRefreshTasks: () => void;
  onCounts: (c: Counts) => void;
  onOpenConversation: (c: Conversation) => void;
  onOpenTask: (id: string) => void;
  /** open an agent's live session in the side panel */
  onPeek: (id: string) => void;
  onNavigate: (route: string) => void;
}) {
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [notes, setNotes] = useState<Note[]>([]); // 小刺's notes waiting for the user
  const [ask, setAsk] = useSessionDraft("today-ask");
  const hasDraft = useNewDrafts().length > 0;
  const pending = useSyncExternalStore(submission.subscribe, submission.pending);
  const { accepted, error: sendError } = useSyncExternalStore(submission.subscribe, submission.snapshot);
  const [brief, setBrief] = useState<Brief>();
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const [asking, setAsking] = useState(false);
  const [assistant, setAssistant] = useState<AssistantState>();
  const models = useAssistantModels(assistant, pending, "today", !!assistant?.can_start_topic, () => void load());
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
      api.assistant().then((s) => { setAssistant(s); setNotes(s.notes.filter((n) => n.state === "needs_user")); }).catch(() => setNotes([])),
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
    const poll = setInterval(() => refresh.current(), 30_000);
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
        if (r.conflict === "already") setNote(tr("这条已在其他设备上处理了"));
        else if (r.conflict === "expired") setNote(tr("Agent 已不再等待这条审批"));
        else setNote(allow ? tr("已允许") : tr("已拒绝"));
      })
      .catch((e) => setNote(tr("操作失败：{0}", (e as Error).message)))
      .finally(() => { setBusy((b) => ({ ...b, [a.id]: false })); refresh.current(); onRefreshTasks(); });
  };

  const agentOff = approvalsOff || tasksState === "off";
  const workFailed = failedFeeds.work || tasksState === "error";
  const failed = tasks.filter((t) => t.status === "failed");
  const planReady = tasks.filter((t) => isLead(t) && t.team?.phase === "plan_ready" && t.status !== "failed");
  const manual = sessions.manual;
  const working = manual.filter(a => a.state === "working" || a.state === "needs" || a.state === "queued");
  const idleOutside = manual.filter(a => !a.hidden && a.state === "idle");
  const past = manual.filter(a => !a.hidden && a.state === "stopped").length;
  // On a phone the rail is hidden: your idle sessions unfold here.
  const [showIdle, setShowIdle] = useState(false);
  const errors = sources.filter((s) => s.state === "error");
  const now = new Date();
  const hour = now.getHours();
  const date = now.toLocaleDateString(locale(), { month: "long", day: "numeric", weekday: "long" });
  const running = working.filter(a => a.state !== "needs").length;
  const read = readMood({
    approvals: approvals.length || (counts?.approvals ?? 0),
    plans: planReady.length,
    notes: notes.length,
    failed: failed.length,
    running,
    needs: counts?.needs ?? needs.length,
    mentions: counts?.mention ?? 0,
    sourceErrors: errors.map((s) => s.name),
    hour,
  });
  const priorities = brief?.items.filter(item => item.state === "open") ?? [];
  const summary = dailySummary(brief);
  const otherChats = needs.filter(chat => !priorities.some(item =>
    item.conversation === chat.id && item.sent === Date.parse(chat.last_message_at)));
  const remaining = Math.max(0, (counts?.needs ?? 0) - needs.length) + Math.max(0, otherChats.length - 8);
  const askCount = approvals.length + notes.length + failed.length + planReady.length;
  const loadFailed = failedFeeds.needs || workFailed;
  const sh = failedFeeds.sources ? { health: "off" as const, label: tr("渠道状态未知") } : sourceHealth(sources);
  const delegate = (item: Item) => {
    setDraft(prepareDraft(item.title, item.advice));
    setDraftError("");
    dialog.current?.showModal();
  };

  const [section, setSection] = useState<"decisions" | "messages">("decisions");
  const activity = (close?: () => void) => (
    <aside className="home-col home-side">
      <section aria-labelledby="h-work">
        <div className="desk-section">
          <h2 className="home-h2" id="h-work"><Activity size={17}/>{tr("Agent 动态")} <span className="home-h2-count">{working.length}</span></h2>
          {!agentOff && <button type="button" onClick={() => { close?.(); onNavigate("agents?tab=usage"); }}>{tr("用量统计")}<ChevronRight size={14}/></button>}
        </div>
        {agentOff ? <div className="home-empty">{tr("还没有启用 Agent 协同")}</div>
          : workFailed && working.length === 0 ? <div className="home-empty is-error">{tr("任务列表没加载出来")}</div>
          : working.length === 0 && idleOutside.length === 0 ? <div className="home-empty">{tr("暂无正在运行的手动会话")}</div>
          : (
            <ul className="work-list">
              {working.map(a => <li key={a.id}><AgentRow a={a} onOpen={id => { close?.(); onPeek(id); }} /></li>)}
              {working.length === 0 && <li className="home-empty">{tr("暂无正在运行的手动会话")}</li>}
              {idleOutside.length > 0 && (
                <li>
                  <button className="ask-more" onClick={() => setShowIdle((v) => !v)} aria-expanded={showIdle}>
                    {showIdle ? tr("收起") : tr("空闲会话 · {0} 个", idleOutside.length)} <ChevronRight size={13} className={`nav-chev${showIdle ? " is-open" : ""}`} />
                  </button>
                </li>
              )}
              {showIdle && idleOutside.map(a => <li key={a.id}><AgentRow a={a} onOpen={id => { close?.(); onPeek(id); }} /></li>)}
            </ul>
          )}
        {past > 0 && <button className="ask-more" onClick={() => { close?.(); onSessions("历史"); }}>{tr("历史会话 ·")} {past}<ChevronRight size={13}/></button>}
      </section>

      <section aria-labelledby="h-src">
        <div className="desk-section">
          <h2 className="home-h2" id="h-src">{tr("消息渠道")}</h2>
          <span className={`health-${sh.health}`}><span className="status-dot" aria-hidden />{sh.label}</span>
        </div>
        {failedFeeds.sources && <div className="home-empty is-error">{tr("渠道状态没刷新出来")}{sources.length ? tr("，下面是上次的结果") : ""}</div>}
        {sources.length === 0 ? (!failedFeeds.sources && <div className="home-empty">{tr("还没有配置渠道")}</div>) : (
          <ul className="src-list">
            {[...sources].sort((a, b) => Number(b.state === "error") - Number(a.state === "error")).map((s) => (
              <li key={s.id} className={`src-row state-${s.state}${waitingForPhone(s) ? " is-waiting" : ""}`} title={s.state === "error" ? s.error : undefined}>
                <PlatformMark platform={s.platform} size={14} />
                <span className="src-name">{s.name}</span>
                <span className="src-sub">{s.state === "error" ? tr("连不上") : s.state === "disabled" ? tr("未启用") : waitingForPhone(s) ? tr("等待首次上报") : relTime(s.last_sync_at)}</span>
                <span className="source-dot" />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="h-dev">
        <h2 className="home-h2" id="h-dev">{tr("设备通知")}</h2>
        <PushControl showUnsupported />
      </section>
    </aside>
  );
  const onboarding = loaded && !failedFeeds.sources && !loadFailed && !tasks.length &&
    !askCount && !sources.some(s => s.state !== "disabled") && (emptyNodes || agentOff);
  const live = assistant?.busy && !assistant.can_start_topic && !models.switching;
  const steer = live && !!assistant?.ticket;
  const { stop, button: stopButton, stopping } = useAssistantStop(live ? assistant?.main : null, pending || asking, load, setNote);
  const queueButton = useRef<HTMLButtonElement>(null);
  const { idleKeys, liveKeys, queueKeys, noSteer } = composerHints(tr);
  const composer = agentOff || onboarding ? null : (
    <form className="home-ask" onSubmit={(e) => {
      e.preventDefault();
      const t = ask.trim();
      if (!t || pending || asking || stopping || models.incomplete) return;
      const form = e.currentTarget;
      const queued = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "queue";
      void submission.run(() => models.send(t, steer && !queued ? "steer" : undefined), () => {
        setAsk("");
        if (form.isConnected && !document.querySelector('dialog[open], [aria-modal="true"]')) {
          submission.dismiss();
          onNavigate("xiaoci?topic=current");
        }
      });
    }}>
      <Sparkles size={19} className="ask-spark" aria-hidden />
      <textarea rows={1} title={steer ? liveKeys : live ? queueKeys : idleKeys}
        onKeyDown={event => composerKeyDown(event, {
          submit: () => live && !steer ? setNote(noSteer) : event.currentTarget.form?.requestSubmit(),
          queue: live ? () => event.currentTarget.form?.requestSubmit(queueButton.current ?? undefined) : undefined,
          stop,
        })} value={ask} readOnly={pending}
        onChange={e => { if (!pending) { submission.dismiss(); setAsk(e.target.value); } }} placeholder={steer ? tr("补充本轮要求…") : live ? tr("当前无法插话，可以排队") : assistant?.can_start_topic ? tr("和小刺开始新话题…") : assistant?.main ? tr("继续小刺当前对话…") : tr("今天想让小刺做点什么？")} aria-label={tr("让小刺去办")} />
      <div className="composer-send">
        {stopButton}
        {steer && <button className="btn btn-quiet turn-action" ref={queueButton} type="submit" value="queue" disabled={pending || !ask.trim() || asking || stopping || models.incomplete} aria-label={tr("排到下一轮")} title={tr("排到下一轮（{0}）", queueKey)}>{tr("排队")}</button>}
        <button className={`btn btn-primary${live ? " turn-action" : ""}`} aria-disabled={pending} disabled={!pending && (!ask.trim() || asking || stopping || models.incomplete)} aria-label={steer ? tr("立即插话") : live ? tr("排到下一轮") : tr("交给小刺")}>
          {steer ? tr("插话") : live ? tr("排队") : <ArrowUp size={19} strokeWidth={2.2}/>}
        </button>
      </div>
      {models.picker}
    </form>

  );
  const highlights = (
    <InboxPriorities home sources={sources} onBrief={setBrief} onDelegate={delegate}
      onPersonal={id => onNavigate(`personal?item=${encodeURIComponent(id)}`)}
      sourceStatus={!loaded ? tr("正在检查消息连接…") : failedFeeds.sources ? tr("消息连接状态未知，显示已保存事项") : undefined}
      onChat={id => {
        api.conversation(id).then(onOpenConversation).catch(() => setNote(tr("无法打开会话，原文仍在事项中")));
      }} />
  );
  return (
    <div className="page home">
      {deskPreview && <header className="desk-top">
        <Sun size={19}/><strong>{tr("今天")}</strong>
        <div className="desk-tools">
          <ActivityDrawer label={errors.length ? tr("{0} 个渠道异常", errors.length) : tr("运行概览")}>{activity}</ActivityDrawer>
          <button className={hasDraft ? "has-draft" : undefined} aria-label={hasDraft ? tr("继续草稿") : tr("新建会话")} onClick={() => onNavigate("new")}><Plus size={20}/></button>
          <AppearancePicker/>
          <DeskActions/>
        </div>
      </header>}
      <div className="home-scroll">
        {deskPreview ? <Overview meta={<>{date} · {greeting(hour)}</>}
          mascot={<Hedgehog mood={read.mood} size={90}/>}
          title={!loaded ? tr("正在更新…") : summary || (askCount ? tr("有 {0} 件事等你处理", askCount) : loadFailed ? tr("部分数据未加载") : tr("暂无待决事项"))}>
          <div className="desk-summary">
            {phoneMenu() && !!(approvals.length || counts?.approvals) && <a href="life-agent://phone/approvals">{tr("待我审批")} {approvals.length || counts?.approvals}</a>}
            <button onClick={() => setSection("messages")}>{counts?.needs ?? needs.length} {tr("条消息待看")}</button>
            <span>·</span><span>{running} {tr("个任务进行中")}</span>
          </div>
        </Overview> : (
        <section className="home-stage" aria-live="polite">
          <div className="meadow">
            <svg viewBox="0 0 128 34" shapeRendering="crispEdges" aria-hidden="true">
              <path fill="currentColor" d="M1 33h9v-1h5v-2h5v1h8v-2h14v2h6v2h12v-2h9v-2h21v2h12v1h8v-2h5v2h8v1h5v1H1z"/>
              <path fill="#8c9a65" d="M15 32v-3h-2v-2h2v2h2v3zm8-2v-3h-2v-2h2v2h2v-6h1v7h2v-2h2v2h-2v2zm10-1v-2h-2v-2h2v2h2v-4h1v6zm60 2v-2h-2v-2h2v2h2v-5h1v7zm12 1v-3h-2v-2h2v2h1v-7h1v6h2v-2h2v2h-2v4z"/>
              <path fill="#d78a49" d="M24 17h3v2h2v2h-2v2h-3v-2h-2v-2h2zm81 2h3v1h1v3h-1v1h-3v-1h-1v-3h1z"/>
              <path fill="#ffce73" d="M25 19h1v2h-1zm81 2h1v1h-1zM40 9h1v2h2v1h-2v2h-1v-2h-2v-1h2zm46-6h1v2h2v1h-2v2h-1V6h-2V5h2z"/>
            </svg>
            <Hedgehog mood={read.mood} size={96} label={read.label} className="home-hh" />
          </div>
          <div className="home-stage-text">
            <div className="home-greet">
              <strong>{greeting(hour)}</strong><span>{date}</span>
              <AppearancePicker />
            </div>
            <h1 className="home-headline">{!loaded ? tr("小刺正在看一圈…") : summary || (loadFailed && askCount === 0 ? tr("有些数据没拉下来，稍后再看") : read.headline)}</h1>
          </div>
        </section>
        )}
        {onboarding && <StartHere links={{ agent: "#/settings?setup=agent",
          phone: isAndroidApp() || isIOSApp() ? "" : "#/settings?setup=phone", personal: "#/personal" }}/>}
        {highlights}
        <dialog className="modal inbox-triage" ref={dialog} aria-label={tr("交给小刺")} onCancel={event => { if (asking) event.preventDefault(); }}>
          <form onSubmit={event => {
            event.preventDefault();
            if (pending || !draft.trim() || asking || models.incomplete) return;
            setAsking(true);
            setDraftError("");
            void assistantSubmissions.priority.run(() => models.send(draft.trim()), () => {
              dialog.current?.close();
              setNote(tr("已交给小刺，可在「小刺」查看进展。事项仍保留在今日重点。"));
            }).finally(() => {
              setDraftError(assistantSubmissions.priority.snapshot().error);
              setAsking(false);
            });
          }}>
            <header className="handoff-head">{tr("交给小刺")}</header>
            <div className="handoff-body">
              <label>{tr("核对内容后，使用首页选中的模型发送给小刺")}
                <textarea rows={6} value={draft} disabled={asking} onChange={event => setDraft(event.target.value)} />
              </label>
              {models.incomplete && <p>{tr("请先在首页输入框下方补全小刺模型设置。")}</p>}
              {pending && !asking && <div role="status">{tr("正在给小刺发送消息，请稍候。")}</div>}
              {draftError && <div role="alert">{draftError}</div>}
            </div>
            <footer className="handoff-foot">
              <button className="btn btn-quiet" type="button" disabled={asking} onClick={() => dialog.current?.close()}>{tr("取消")}</button>
              <button className="btn btn-primary" disabled={pending || asking || !draft.trim() || models.incomplete}>{asking ? tr("发送中…") : tr("确认交给小刺")}</button>
            </footer>
          </form>
        </dialog>
        {!deskPreview && composer}
        {accepted && <div className="notice home-note" role="status">{tr("已交给小刺，可在「小刺」查看进展。")}<button type="button" className="btn btn-quiet" onClick={submission.dismiss}>{tr("知道了")}</button></div>}
        {pending && <div className="notice home-note" role="status">{tr("正在交给小刺…")}</div>}
        {sendError && <div className="notice home-note" role="alert">{tr("发送未确认，草稿已保留。请先查看小刺对话再重试。")}{sendError}</div>}
        {note && <div className="notice home-note" role="status">{note}</div>}

        {deskPreview && <div className="desk-switch">
          <button aria-pressed={section === "decisions"} onClick={() => setSection("decisions")}>{tr("待处理")} <span>{askCount}</span></button>
          <button aria-pressed={section === "messages"} onClick={() => setSection("messages")}>{tr("消息")} <span>{counts?.needs ?? needs.length}</span></button>
        </div>}
        <div className="home-grid">
          <section className="home-col" aria-label={deskPreview && section === "messages" ? tr("消息") : tr("待你决策")}>
            <div hidden={deskPreview && section !== "decisions"}>
            <div className="desk-section">
              <h2 className="home-h2" id="h-asks"><Inbox size={17}/>{tr("待你决策")} <span className="home-h2-count">{askCount}</span></h2>
              {((counts?.approvals ?? 0) > 0 || approvals.length > 0) && <span className="desk-alert">{tr("待审批")} {approvals.length || counts?.approvals}</span>}
            </div>
            {loadFailed && <div className="home-empty is-error">{failedFeeds.needs ? tr("消息") : tr("Agent 任务")}{tr("没加载出来，下面的列表可能不全")}</div>}
            {askCount === 0 ? (
              !workFailed && <div className="home-empty">{loaded ? tr("暂无需要你决定的事项") : tr("加载中…")}</div>
            ) : (
              <ul className="ask-list">
                {approvals.map((a) => (
                  <li key={a.id} className="ask ask-approval">
                    <div className="ask-head">
                      <ShieldAlert size={15} className="ask-icon tone-warn" />
                      <span className="ask-title">
                        <b className="ask-kind">{a.tool}</b><span className="ask-kind">{tr("等你批准")}</span>
                        {a.task_title && <button className="ask-link" onClick={() => (deskPreview ? onPreview : onOpenTask)(a.task_id)}> · {a.task_title}</button>}
                      </span>
                      <span className="ask-time">{relTime(a.created_at)}</span>
                    </div>
                    {deskPreview && <div className="desk-risk">{tr("允许后，Agent 将使用")} {a.tool} {tr("执行本次请求。")}{!a.input && tr("未提供具体参数，请先核对上下文。")}</div>}
                    {a.input && <code className="ask-code">{a.input}</code>}
                    <div className="ask-actions">
                      <button className="btn btn-allow" disabled={busy[a.id]} onClick={() => decide(a, true)}>{tr("允许")}</button>
                      <button className="btn btn-ghost" disabled={busy[a.id]} onClick={() => decide(a, false)}>{tr("拒绝")}</button>
                      <button className="btn btn-quiet" onClick={() => (deskPreview ? onPreview : onOpenTask)(a.task_id)}>{tr("看上下文")} <ChevronRight size={13} /></button>
                    </div>
                  </li>
                ))}
                {notes.map((n) => (
                  <li key={n.id}>
                    <button className="ask ask-row" onClick={() => onNavigate("xiaoci?topic=current")}>
                      <ClipboardList size={15} className="ask-icon tone-warn" />
                      <span className="ask-main">
                        <span className="ask-title"><b className="ask-kind">{tr("任务待你确认")}</b> · {n.title}</span>
                        {n.reason && <span className="ask-sub">{n.reason}</span>}
                      </span>
                      <span className="ask-time">{relTime(n.updated_at)}</span>
                    </button>
                  </li>
                ))}
                {planReady.map((t) => (
                  <li key={t.id}>
                    <button className="ask ask-row" onClick={() => (deskPreview ? onPreview : onOpenTask)(t.id)}>
                      <Users size={15} className="ask-icon tone-warn" />
                      <span className="ask-title"><b className="ask-kind">{tr("团队计划待确认")}</b> · {t.title}</span>
                      <span className="ask-time">{relTime(t.updated_at)}</span>
                    </button>
                  </li>
                ))}
                {failed.map((t) => (
                  <li key={t.id}>
                    <button className="ask ask-row" onClick={() => (deskPreview ? onPreview : onOpenTask)(t.id)}>
                      <AlertTriangle size={15} className="ask-icon tone-err" />
                      <span className="ask-title"><b className="ask-kind">{tr("任务失败")}</b> · {t.title}</span>
                      <span className="ask-time">{relTime(t.updated_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            </div>
            <div hidden={deskPreview && section !== "messages"}>
            {deskPreview && failedFeeds.needs && <div className="home-empty is-error" role="alert">{tr("消息未能刷新，列表可能不全")}</div>}
            <div className="desk-section">
              <h2 className="home-h2">{tr("需要看的会话")}</h2>
              <button onClick={() => onNavigate("messages")}>{tr("全部消息")} <ArrowUpRight size={14}/></button>
            </div>
            {loaded && !failedFeeds.needs && !otherChats.length && !remaining && <div className="home-empty">{tr("暂无其他需要看的会话")}</div>}
            <ul className="ask-list">
                {otherChats.slice(0, 8).map((c) => (
                  <li key={c.id}>
                    <button className="ask ask-row ask-conv" onClick={() => onOpenConversation(c)}>
                      <Avatar title={c.title} src={c.avatar} platform={c.platform} size={36} />
                      <span className="ask-main">
                        <span className="ask-title">
                          <b>{c.title}</b>
                          {c.mentions > 0 && <span className="conv-at"><AtSign size={11} strokeWidth={2.4} />{tr("我")}</span>}
                        </span>
                        <span className="ask-sub">{c.kind === "group" && c.last_sender ? `${c.last_sender}：` : ""}{messagePreview(c.last_preview, c.platform === "feishu" || c.source === "extension:larkx:larkx")}</span>
                      </span>
                      <span className="ask-time">{listTime(c.last_message_at)}</span>
                    </button>
                  </li>
                ))}
                {remaining > 0 && (
                  <li><button className="ask-more" onClick={() => onNavigate("messages")}>{tr("还有")} {remaining} {tr("条，去消息里看")} <ChevronRight size={13} /></button></li>
                )}
            </ul>
            </div>
          </section>

          {!deskPreview && activity()}
        </div>
      </div>
      {deskPreview && composer && <footer className="desk-dock">{composer}</footer>}
    </div>
  );
}
