import { WorkspaceSwitch } from "../packages/workspaces";
import { tr, locale } from "@life-agent/language/locale";
import { isAndroidApp, isIOSApp } from "../lib/push";
import { StartHere } from "../packages/onboarding";
import { ActivityDrawer, Overview, DeskActions } from "../packages/desk";
import { useSessionDraft } from "../lib/useSessionDraft";
import { useNewDrafts } from "../lib/useTaskDraft";
import { phoneMenu } from "../packages/phone";
import { composerKeyDown, composerHints } from "../packages/composer";
import { TurnButton, TurnOptions } from "../packages/composer/TurnStop";
import { useAssistantStop } from "./useAssistantStop";
import { AppearancePicker } from "../packages/appearance";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { InboxPriorities } from "./InboxPriorities";
import { dailySummary, draftGoal, handoffLabel, mayDelegate, prepareDraft, sameItem, type Brief, type Item } from "../packages/priority";
import { AlertTriangle, AtSign, ChevronRight, ClipboardList, ArrowUpRight, Plus, Sun, Activity, Sparkles, Users, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, subscribe } from "../api";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { greeting, readMood } from "../hedgehog/mood";
import { PlatformMark } from "../platform";
import { listTime, relTime } from "../lib/time";
import { needsPlanReview, receiptHref } from "../lib/task";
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
 * 待处理和消息分开查看，运行概览按需展示 Agent 动态、消息渠道和设备通知。
 */
export function HomePage({ emptyNodes, peek, onPreview, counts, onCounts, onOpenConversation, onPeek, onSessions, onNavigate, tasks, tasksState, onRefreshTasks, sessions }: {
  emptyNodes: boolean;
  peek?: string | null;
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
  const [material, setMaterial] = useState("");
  const [source, setSource] = useState<Item>();
  const [refreshBrief, setRefreshBrief] = useState(0);
  const drawer = useRef<HTMLDialogElement>(null);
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
      api.assistant().then((s) => { setAssistant(s); setNotes(s.notes.filter((n) => n.state === "needs_user")); }),
    ]).then((rs) => {
      // 503 is the hub saying "agent orchestration is off"; any other failure is just a failed load.
      const off = rs[3].status === "rejected" && rs[3].reason instanceof ApiError && rs[3].reason.status === 503;
      setApprovalsOff(off);
      setFailedFeeds({ needs: rs[1].status === "rejected", work: !off && (rs[3].status === "rejected" || rs[4].status === "rejected"), sources: rs[2].status === "rejected" });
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
  const failed = tasks.filter((t) => t.status === "failed" && !t.parent_id);
  const planReady = tasks.filter(needsPlanReview);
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
  const questions = Object.entries(assistant?.main?.team?.retired ? {} : assistant?.main?.team?.questions ?? {});
  const activeNotes = assistant?.notes.filter(n => (n.state === "running" || n.state === "review") && !n.pending_approvals) ?? [];
  const ongoing = brief?.items.filter(item => item.handoff && ["working", "queued"].includes(item.handoff.state)) ?? [];
  const hasMain = !!(assistant?.busy && !assistant.main?.pending_approvals && !activeNotes.length && !ongoing.length);
  const delegated = ongoing.length + activeNotes.length + Number(hasMain);
  const running = working.filter(a => a.state !== "needs").length + delegated;
  const tracking = !!ongoing.length;
  useEffect(() => {
    if (tracking) setRefreshBrief(n => n + 1);
  }, [tracking, assistant?.main?.updated_at, assistant?.busy]);
  const read = readMood({
    approvals: approvals.length || (counts?.approvals ?? 0),
    plans: planReady.length,
    notes: notes.length + questions.length,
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
  const askCount = approvals.length + notes.length + questions.length + planReady.length;
  const loadFailed = failedFeeds.needs || workFailed;
  const sh = failedFeeds.sources ? { health: "off" as const, label: tr("渠道状态未知") } : sourceHealth(sources);
  const delegate = (item: Item) => {
    setSource(item);
    setDraft(draftGoal(item.advice));
    setMaterial(item.title);
    setDraftError("");
    dialog.current?.showModal();
  };

  const current = source && brief?.items.find(item => sameItem(item, source));
  const blocked = !!source && (!current || current.revision !== source.revision || !mayDelegate(current));
  const canDelegate = !!source && !pending && !asking && !blocked && !!draft.trim() && !!material.trim() && !models.incomplete;
  const [section, setSection] = useState<"decisions" | "messages" | "failures">("decisions");
  useEffect(() => {
    if (section === "failures" && !failed.length) setSection("decisions");
  }, [section, failed.length]);
  const activity = (close: () => void) => (
    <aside className="home-col home-side">
      {delegated > 0 && <section aria-labelledby="h-assistant">
        <h2 className="home-h2" id="h-assistant">{tr("小刺在办")} <span className="home-h2-count">{delegated}</span></h2>
        <ul className="work-list">
          {ongoing.map(item => item.handoff && <li key={item.handoff.task + "-" + item.handoff.request}>
            <a className="ask ask-row" href={receiptHref(item.handoff)} onClick={close}>
              <span className="ask-title"><b className="ask-kind">{handoffLabel(item.handoff, item.revision)}</b> · {item.title}</span>
              <ChevronRight size={14}/>
            </a>
          </li>)}
          {activeNotes.map(n => <li key={n.id}>
            <button className="ask ask-row" onClick={() => { close(); onPreview(n.task_id); }}>
              <span className="ask-title"><b className="ask-kind">{n.state === "review" ? tr("等待验收") : tr("进行中")}</b> · {n.title}</span>
              <ChevronRight size={14}/>
            </button>
          </li>)}
          {hasMain && <li><button className="ask ask-row" onClick={() => { close(); onNavigate("xiaoci?topic=current"); }}>
            {tr("回到小刺对话")} <ChevronRight size={14}/></button></li>}
        </ul>
      </section>}
      <section aria-labelledby="h-work">
        <div className="desk-section">
          <h2 className="home-h2" id="h-work"><Activity size={17}/>{tr("Agent 动态")} <span className="home-h2-count">{working.length}</span></h2>
          {!agentOff && <button type="button" onClick={() => { close(); onNavigate("agents?tab=usage"); }}>{tr("用量统计")}<ChevronRight size={14}/></button>}
        </div>
        {agentOff ? <div className="home-empty">{tr("还没有启用 Agent 协同")}</div>
          : workFailed && working.length === 0 ? <div className="home-empty is-error">{tr("任务列表没加载出来")}</div>
          : working.length === 0 && idleOutside.length === 0 ? <div className="home-empty">{tr("暂无正在运行的手动会话")}</div>
          : (
            <ul className="work-list">
              {working.map(a => <li key={a.id}><AgentRow a={a} onOpen={id => { close(); onPeek(id); }} /></li>)}
              {working.length === 0 && <li className="home-empty">{tr("暂无正在运行的手动会话")}</li>}
              {idleOutside.length > 0 && (
                <li>
                  <button className="ask-more" onClick={() => setShowIdle((v) => !v)} aria-expanded={showIdle}>
                    {showIdle ? tr("收起") : tr("空闲会话 · {0} 个", idleOutside.length)} <ChevronRight size={13} className={`nav-chev${showIdle ? " is-open" : ""}`} />
                  </button>
                </li>
              )}
              {showIdle && idleOutside.map(a => <li key={a.id}><AgentRow a={a} onOpen={id => { close(); onPeek(id); }} /></li>)}
            </ul>
          )}
        {past > 0 && <button className="ask-more" onClick={() => { close(); onSessions("历史"); }}>{tr("历史会话 ·")} {past}<ChevronRight size={13}/></button>}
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
  const { stopAction, stopping } = useAssistantStop(live && peek !== assistant?.main?.id ? assistant?.main : null, pending || asking, load, setNote);
  const askForm = useRef<HTMLFormElement>(null);
  const { idleKeys, liveKeys, queueKeys, noSteer } = composerHints(tr);
  const canAsk = !!ask.trim() && !asking && !stopping && !models.incomplete;
  const submitAsk = (mode?: "steer") => {
    const form = askForm.current;
    if (!form || !canAsk || pending) return;
    void submission.run(() => models.send(ask.trim(), mode), () => {
      setAsk("");
      if (form.isConnected && !document.querySelector('dialog[open], [aria-modal="true"]')) {
        submission.dismiss();
        onNavigate("xiaoci?topic=current");
      }
    });
  };
  const submitCurrent = () => live && !steer ? setNote(noSteer) : submitAsk(steer ? "steer" : undefined);
  const composer = agentOff || onboarding ? null : (
    <form className="home-ask" ref={askForm} onSubmit={e => { e.preventDefault(); submitCurrent(); }}>
      <Sparkles size={19} className="ask-spark" aria-hidden />
      <textarea rows={1} title={steer ? liveKeys : live ? queueKeys : idleKeys}
        onKeyDown={event => composerKeyDown(event, {
          submit: submitCurrent,
          queue: live ? () => submitAsk() : undefined,
          stop: stopAction?.onStop,
        })} value={ask} readOnly={pending}
        onChange={e => { if (!pending) { submission.dismiss(); setAsk(e.target.value); } }} placeholder={steer ? tr("补充本轮要求…") : live ? tr("当前无法插话，可以排队") : assistant?.can_start_topic ? tr("和小刺开始新话题…") : assistant?.main ? tr("继续小刺当前对话…") : tr("今天想让小刺做点什么？")} aria-label={tr("让小刺去办")} />
      <div className="composer-send">
        {live && !!ask.trim() && <TurnOptions disabled={pending || !canAsk}
          onQueue={() => submitAsk()} onSteer={steer ? submitCurrent : undefined}/>}
        {(!live || stopAction) && <TurnButton stop={stopAction} pending={pending} disabled={!pending && !canAsk} label={tr("交给小刺")}/>}
      </div>
      {models.picker}
    </form>

  );
  const highlights = (
    <InboxPriorities home sources={sources} version={refreshBrief} onBrief={setBrief} onDelegate={agentOff ? undefined : delegate}
      onPersonal={id => onNavigate(`personal?item=${encodeURIComponent(id)}`)}
      sourceStatus={!loaded ? tr("正在检查消息连接…") : failedFeeds.sources ? tr("消息连接状态未知，显示已保存事项") : undefined}
      onChat={id => {
        api.conversation(id).then(onOpenConversation).catch(() => setNote(tr("无法打开聊天，原文仍在事项中")));
      }} />
  );
  return (
    <div className="page home">
      <header className="desk-top">
        <div className="desk-bar">
          <WorkspaceSwitch place="today" />
          <Sun size={19}/><strong>{tr("今天")}</strong>
          <div className="desk-tools">
            <ActivityDrawer dialogRef={drawer} label={errors.length ? tr("{0} 个渠道异常", errors.length) : tr("运行概览")}>{activity}</ActivityDrawer>
            <button className={hasDraft ? "has-draft" : undefined} aria-label={hasDraft ? tr("继续草稿") : tr("新建会话")} onClick={() => onNavigate("new")}><Plus size={20}/></button>
            <AppearancePicker/>
            <DeskActions/>
          </div>
        </div>
      </header>
      <div className="home-scroll">
        <Overview meta={<>{date} · {greeting(hour)}</>}
          mascot={<Hedgehog mood={read.mood} size={90}/>}
          title={!loaded ? tr("正在更新…") : askCount && delegated ? tr("{0} 件等你决定，{1} 件小刺在办", askCount, delegated)
            : askCount ? tr("有 {0} 件事等你处理", askCount) : summary || (loadFailed ? tr("部分数据未加载") : tr("暂无待决事项"))}>
          <div className="desk-summary">
            {phoneMenu() && !!(approvals.length || counts?.approvals) && <a href="life-agent://phone/approvals">{tr("待我审批")} {approvals.length || counts?.approvals}</a>}
            <button onClick={() => setSection("messages")}>{counts?.needs ?? needs.length} {tr("条消息待看")}</button>
            {!!running && <><span>·</span><button aria-haspopup="dialog" onClick={() => drawer.current?.showModal()}>{running} {tr("个任务进行中")}</button></>}
          </div>
        </Overview>
        {onboarding && <StartHere links={{ agent: "#/settings?setup=agent",
          phone: isAndroidApp() || isIOSApp() ? "" : "#/settings?setup=phone", personal: "#/personal" }}/>}
        {highlights}
        <dialog className="modal inbox-triage" ref={dialog} aria-label={tr("交给小刺")} onCancel={event => { if (asking) event.preventDefault(); }}>
          <form onSubmit={event => {
            event.preventDefault();
            if (!canDelegate || !source) return;
            setAsking(true);
            setDraftError("");
            void assistantSubmissions.priority.run(() => models.send(prepareDraft(material, source.advice, draft), source), () => {
              dialog.current?.close();
              setNote(tr("已交给小刺，可在原事项查看进度。"));
            }).finally(() => {
              setDraftError(assistantSubmissions.priority.snapshot().error);
              setRefreshBrief(n => n + 1);
              void load();
              setAsking(false);
            });
          }}>
            <header className="handoff-head">{tr("交给小刺")}</header>
            <div className="handoff-body">
              <label>{tr("想让小刺怎么帮你？")}
                <textarea rows={2} value={draft} disabled={asking} onChange={event => setDraft(event.target.value)} />
              </label>
              <label>{tr("参考内容")}
                <textarea rows={3} value={material} disabled={asking} onChange={event => setMaterial(event.target.value)} />
              </label>
              <small>{tr("只请小刺准备材料，不要求代发或执行。使用首页选中的模型。")}</small>
              {models.incomplete && <p>{tr("请先在首页输入框下方补全小刺模型设置。")}</p>}
              {pending && !asking && <div role="status">{tr("正在给小刺发送消息，请稍候。")}</div>}
              {asking ? null : blocked && current?.handoff ? <div role="status">
                {tr("已有委托，先核对原会话。")} <a className="priority-handoff" href={receiptHref(current.handoff)} onClick={() => dialog.current?.close()}>
                  {handoffLabel(current.handoff, current.revision)}
                </a>
              </div> : blocked ? <div role="alert">{tr("事项已更新或撤销，请先核对最新内容")}</div>
                : draftError && <div role="alert">{draftError}</div>}
            </div>
            <footer className="handoff-foot">
              <button className="btn btn-quiet" type="button" disabled={asking} onClick={() => dialog.current?.close()}>{tr("取消")}</button>
              <button className="btn btn-primary" disabled={!canDelegate}>{asking ? tr("发送中…") : tr("确认交给小刺")}</button>
            </footer>
          </form>
        </dialog>
        {accepted && <div className="notice home-note" role="status">{tr("已交给小刺，可在「小刺」查看进展。")}<button type="button" className="btn btn-quiet" onClick={submission.dismiss}>{tr("知道了")}</button></div>}
        {pending && <div className="notice home-note" role="status">{tr("正在交给小刺…")}</div>}
        {sendError && <div className="notice home-note" role="alert">{tr("发送未确认，草稿已保留。请先查看小刺对话再重试。")}{sendError}</div>}
        {note && <div className="notice home-note" role="status">{note}</div>}

        <div className="desk-switch">
          <button aria-pressed={section === "decisions"} onClick={() => setSection("decisions")}>{tr("待处理")} <span>{askCount}</span></button>
          <button aria-pressed={section === "messages"} onClick={() => setSection("messages")}>{tr("消息")} <span>{counts?.needs ?? needs.length}</span></button>
          {failed.length > 0 && <button aria-pressed={section === "failures"} onClick={() => setSection("failures")}>{tr("失败任务")} <span>{failed.length}</span></button>}
        </div>
        <section className="home-col" aria-label={section === "messages" ? tr("消息") : section === "failures" ? tr("失败任务") : tr("待你决策")}>
          <div hidden={section !== "decisions"}>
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
                        {a.task_title && <button className="ask-link" onClick={() => onPreview(a.task_id)}> · {a.task_title}</button>}
                      </span>
                      <span className="ask-time">{relTime(a.created_at)}</span>
                    </div>
                    <div className="desk-risk">{tr("允许后，Agent 将使用")} {a.tool} {tr("执行本次请求。")}{!a.input && tr("未提供具体参数，请先核对上下文。")}</div>
                    {a.input && <code className="ask-code">{a.input}</code>}
                    <div className="ask-actions">
                      <button className="btn btn-allow" disabled={busy[a.id]} onClick={() => decide(a, true)}>{tr("允许")}</button>
                      <button className="btn btn-ghost" disabled={busy[a.id]} onClick={() => decide(a, false)}>{tr("拒绝")}</button>
                      <button className="btn btn-quiet" onClick={() => onPreview(a.task_id)}>{tr("看上下文")} <ChevronRight size={13} /></button>
                    </div>
                  </li>
                ))}
                {questions.map(([id, text]) => (
                  <li key={id}>
                    <button className="ask ask-row" onClick={() => onNavigate("xiaoci?topic=current&question=" + encodeURIComponent(id))}>
                      <Sparkles size={15} className="ask-icon"/>
                      <span className="ask-title"><b className="ask-kind">{tr("小刺等你回复")}</b> · {text}</span>
                      <ChevronRight size={14}/>
                    </button>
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
                    <button className="ask ask-row" onClick={() => onPreview(t.id)}>
                      <Users size={15} className="ask-icon tone-warn" />
                      <span className="ask-title"><b className="ask-kind">{tr("团队计划待确认")}</b> · {t.title}</span>
                      <span className="ask-time">{relTime(t.updated_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div hidden={section !== "failures"}>
              <ul className="ask-list">
                {failed.map((t) => (
                  <li key={t.id}>
                    <button className="ask ask-row" onClick={() => onPreview(t.id)}>
                      <AlertTriangle size={15} className="ask-icon tone-err" />
                      <span className="ask-title"><b className="ask-kind">{tr("任务失败")}</b> · {t.title}</span>
                      <span className="ask-time">{relTime(t.updated_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
          </div>
          <div hidden={section !== "messages"}>
            {failedFeeds.needs && <div className="home-empty is-error" role="alert">{tr("消息未能刷新，列表可能不全")}</div>}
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
      </div>
      {composer && <footer className="desk-dock">{composer}</footer>}
    </div>
  );
}
