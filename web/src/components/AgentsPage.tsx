import { ActionMenu } from "../packages/controls";
import { Bot, Clock3, History, Pencil, Play, Plus, Trash2, Users, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, isMock, subscribe } from "../api";
import { buildConversationWatermark, createReviewReplyStore } from "../packages/composer/confirmedSend";
import "../packages/composer/confirmed-send.css";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { StepSummary } from "./WorkflowStep";
import { RuleInfo } from "./MessageRules";
import { STATUS, TEAM_PHASE, isLive } from "../lib/task";
import { relTime } from "../lib/time";
import type { AgentPreset, Conversation, MessageRule, Task, Template, TemplateKind, WorkflowRun } from "../types";
import { TemplateEditor, templateLabel } from "./TemplateEditor";

const tabs = [
  { key: "resident", icon: Bot, label: templateLabel.resident, hint: "给常用的 Agent 留一个固定会话，随时续聊，也可以让它定时执行指令。" },
  { key: "team", icon: Users, label: "团队", hint: "选择团队，写下目标。确认计划后，成员才会开始执行。" },
  { key: "workflow", icon: Workflow, label: "工作流", hint: "按步骤安排 Agent 和团队接力。要用新消息触发，请在对应会话打开「消息规则」。" },
  { key: "runs", icon: History, label: "运行记录", hint: "查看工作流的每一步，确认下一步或重试失败的步骤。" },
] as const;
type Tab = typeof tabs[number]["key"];
const runStatus = {
  running: ["运行中", "run"], waiting: ["待确认", "warn"], failed: ["失败", "err"],
  draft: ["待审核回复", "warn"], sending: ["发送中", "run"], sent: ["已发送", "ok"], uncertain: ["发送待核实", "warn"],
  done: ["已完成", "ok"], cancelled: ["已取消", "off"],
};

export function AgentsPage({ tasks, onLaunch, onPeek, onOpenConversation, section, runID, conversation, templateID }: {
  templateID: string | null;
  tasks: Task[];
  onOpenConversation: (conv: Conversation) => void;
  onLaunch: (t: Template) => void;
  onPeek: (id: string) => void;
  section: string | null;
  runID: string | null;
  conversation: string | null;
}) {
  const tab = tabs.find((t) => t.key === (runID ? "runs" : section)) ?? tabs[0];
  const [data, setData] = useState<{ templates: Template[]; presets: AgentPreset[]; runs: WorkflowRun[]; rules: MessageRule[] }>();
  const [edit, setEdit] = useState<{ kind: TemplateKind; initial?: Template }>();
  const [pendingOnly, setPendingOnly] = useState(false);
  const [resetting, setResetting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const seq = useRef(0);
  const load = useCallback(async () => {
    const id = ++seq.current;
    try {
      const [templates, presets, runs, rules] = await Promise.all([api.templates(), api.agents(), api.workflowRuns(conversation, templateID, runID), api.messageRules()]);
      if (id === seq.current) { setData({ templates, presets, runs, rules }); setLoadError(""); }
    } catch (e) { if (id === seq.current) setLoadError((e as Error).message); }
  }, [conversation, templateID, runID]);
  useEffect(() => {
    setData(undefined); setPendingOnly(false);
    load();
    let tick: ReturnType<typeof setTimeout>;
    const unsub = subscribe(() => { clearTimeout(tick); tick = setTimeout(load, 500); });
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => { ++seq.current; clearTimeout(tick); clearInterval(timer); unsub(); };
  }, [load]);
  const act = async (f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await f(); } catch (e) { setError((e as Error).message); }
    finally { await load(); setBusy(false); }
  };
  const display = (id?: string) => data?.presets.find((a) => a.name === id)?.title || id || "";
  const templates = data?.templates.filter((t) => t.kind === tab.key) ?? [];
  const teams = data?.templates.filter((t) => t.kind === "team") ?? [];
  const phase = (r: WorkflowRun) => r.state === "running" && r.steps[r.current]?.roster
    ? r.team_phase ?? tasks.find((t) => t.id === r.steps[r.current]?.task_id)?.team?.phase : undefined;
  const pending = (r: WorkflowRun) => ["waiting", "draft", "uncertain"].includes(r.state) || phase(r) === "plan_ready";
  const waiting = data?.runs.filter(pending).length ?? 0;
  const open = (id: string) => act(async () => onOpenConversation(await api.conversation(id)));
  const select = (key: Tab) => { setError(""); setPendingOnly(false); location.hash = "/agents?tab=" + key; };
  const scoped = data?.runs.filter((r) => !conversation || r.conversation_id === conversation) ?? [];
  const flowName = data?.templates.find((t) => t.id === templateID)?.name || scoped[0]?.name;
  const channel = scoped.find((r) => r.trigger)?.trigger?.title || data?.rules.find((r) => r.conversation_id === conversation)?.title;
  const runs = scoped.filter((r) => !pendingOnly || pending(r)).sort((a, b) => Number(b.id === runID) - Number(a.id === runID) || Number(pending(b)) - Number(pending(a)));
  const kind = tab.key;

  return <div className="page agents-page">
    <header className="page-head">
      <div className="page-title-row">
        <h1>Agent</h1>
        {isMock() && <span className="mock-tag">示例数据</span>}
        <div className="page-title-actions">
          {kind !== "runs" && (templates.length > 0 || kind === "workflow") && <button className="btn btn-ghost" disabled={!data?.presets.length} onClick={() => setEdit({ kind })}><Plus size={15} />新建{tab.label}</button>}
        </div>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(({ key, icon: Icon, label }) => <button key={key} role="tab" aria-selected={kind === key}
          className={`tab${kind === key ? " is-active" : ""}`} tabIndex={kind === key ? 0 : -1} onKeyDown={e => {
            const index = tabs.findIndex(t => t.key === key);
            const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
              : e.key === "ArrowRight" ? (index + 1) % tabs.length
              : e.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : -1;
            if (next < 0) return;
            e.preventDefault();
            (e.currentTarget.parentElement!.children[next] as HTMLElement).focus();
            select(tabs[next].key);
          }} onClick={() => select(key)}>
          <Icon size={15} />{label}{key === "runs" && waiting > 0 && <span className="tab-count">{waiting}</span>}
        </button>)}
      </div>
    </header>
    <div className="agent-library" key={kind + runID}>
      {(loadError || error) && <div role="alert" className="notice">{loadError || error} <button className="btn btn-ghost" onClick={() => { setError(""); load(); }}>刷新</button></div>}
      {!data && !loadError && <p>加载中…</p>}
      {data && <>
        <p className="library-hint">{tab.hint}</p>
        {kind === "workflow" && <article className="library-item"><div className="library-heading"><h2>Meego 需求交付</h2><a className="btn btn-ghost" href="#/dev?delivery=new">从需求开始</a></div><p>写方案、独立评审、开发、测试与受保护的 MR 合入。方案和合入版本由你确认。</p></article>}
        {kind !== "runs" && !data.presets.length && <div className="library-empty">
          <Hedgehog mood="idle" size={64} /><strong>先配置 Agent 预设</strong>
          <span>在 config.yaml 的 agents 中指定节点、工作区和运行时，重启 hub 后即可创建。</span>
        </div>}
        {kind !== "runs" && !!data.presets.length && kind !== "workflow" && !templates.length && <div className="library-empty">
          <Hedgehog mood="idle" size={64} />
          <strong>还没有{tab.label}</strong>
          <span>{data.presets.length} 个预设，{data.presets.filter((p) => p.available).length} 个在线</span>
          <button className="btn btn-primary" onClick={() => setEdit({ kind })}><Plus size={14} />创建第一个{tab.label}</button>
        </div>}
        {templates.map((t) => {
          const task = tasks.find((x) => x.id === t.task_id);
          const agent = data.presets.find((p) => p.name === t.agent);
          const status = task && STATUS[task.status];
          return <article className={`library-item library-${t.kind}`} key={t.id}>
            <div className="library-heading">
              <span className="library-symbol" aria-hidden="true"><tab.icon size={20} /></span>
              <h2>{t.name}</h2>
              {status && <span className={`task-pill tone-${status.tone}`}>{status.label}</span>}
              {agent && !agent.available && <span className="task-pill tone-warn" title={agent.reason}>离线</span>}
              <div className="library-controls">
                <ActionMenu label={`管理${t.name}`}>
                <button title="编辑" aria-label={`编辑${t.name}`} onClick={() => setEdit({ kind: t.kind, initial: t })}><Pencil size={15} />编辑</button>
                <button className="destructive" disabled={busy} title="删除" aria-label={`删除${t.name}`} onClick={() => {
                  if (confirm(`删除「${t.name}」？${t.kind === "workflow" ? "关联消息规则会一同删除。" : ""}已启动的任务和运行记录会保留。`)) act(() => api.deleteTemplate(t.id));
                }}><Trash2 size={15} />删除</button>
                </ActionMenu>
              </div>
            </div>
            {t.kind === "resident" && <>
              <p>{display(t.agent)}{agent && ` · ${agent.node} / ${agent.workspace} · ${agent.runtime}`}</p>
              {t.single_conversation && <p>来源限制 · {t.usage?.closed || !t.bound_conversation_id ? "等待绑定首个聊天会话" : `已绑定「${t.usage?.bound_title || "原会话"}」`}</p>}
              {t.notes && <details className="resident-notes"><summary>长期说明{t.assistant_role && ` · 小刺团队 / ${t.assistant_role === "reviewer" ? "只读复核" : "执行"}`}</summary><p>{t.notes}</p></details>}
              {(t.usage || !!t.cost_limit_usd) && <p>
                {t.usage?.closed ? "上次会话" : "本次会话"} · 已返回 {t.usage?.results ?? 0} 次结果
                {t.usage && t.usage.priced > 0 && ` · 已上报 $${t.usage.cost_usd.toFixed(4)}`}
                {t.usage && t.usage.results > t.usage.priced && ` · ${t.usage.results - t.usage.priced} 次未上报费用`}
                {!!t.cost_limit_usd && ` · 阈值 $${t.cost_limit_usd}`}
              </p>}
              {task?.activity && <p>{task.activity}</p>}
            </>}
            {!!t.interval_minutes && <>
              <div className="library-timer"><Clock3 size={14} />每 {t.interval_minutes} 分钟
                {t.paused ? " · 已暂停" : t.next_at ? " · 下次 " + new Date(t.next_at).toLocaleString() : ""}
                <button disabled={busy} className="btn btn-ghost btn-sm" onClick={() => act(() => api.schedule(t.id, !t.paused))}>{t.paused ? "恢复定时" : "暂停定时"}</button>
                {!!t.skipped_ticks && <span> · 上轮未结束，累计跳过 {t.skipped_ticks} 次</span>}
              </div>
              {t.last_error && <p className="composer-err">{t.last_error}</p>}
            </>}
            {t.kind === "team" && <dl className="team-roster">
              {[t.agent, ...(t.members ?? [])].map((id, i) => {
                const person = data.presets.find(a => a.name === id);
                return <div key={i}><dt>{i ? "执行" : "主持"}</dt>
                  <dd>{display(id)}{person && <small>{person.runtime}</small>}
                    {!person?.available && <span className="task-pill tone-warn" title={person?.reason}>离线</span>}
                  </dd>
                </div>;
              })}
            </dl>}
            {t.steps && <ol className="library-steps">{t.steps.map((s, i) => <li key={i}><StepSummary step={s} teams={teams} display={display} /></li>)}</ol>}
            {t.draft_reply && <p>从会话启动时，最后一步会起草回复供你审核。</p>}
            {t.kind === "workflow" && data.rules.filter((rule) => rule.template_id === t.id).map((rule) =>
              <div className="rule-line" key={rule.id}>
                <RuleInfo name={rule.title + " · " + rule.source} rule={rule} />
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act(() => api.pauseMessageRule(rule.id, !rule.paused))}>{rule.paused ? "恢复规则" : "暂停规则"}</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => open(rule.conversation_id)}>查看会话</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => {
                  if (confirm(`移除「${rule.title}」的消息规则？`)) act(() => api.deleteMessageRule(rule.id));
                }}>移除规则</button>
              </div>)}
            <div className="library-actions">
              {t.kind === "workflow" && <>
                <button className="btn btn-ghost" onClick={() => { location.hash = "/agents?tab=runs&template=" + encodeURIComponent(t.id); }}>查看运行记录</button>
                {t.last_scheduled_id && <button className="btn btn-ghost" onClick={() => {
                  location.hash = "/agents?template=" + encodeURIComponent(t.id) + "&run=" + encodeURIComponent(t.last_scheduled_id!);
                }}>上次定时运行</button>}
              </>}
              {t.kind === "resident" && t.task_id && <button className="btn btn-quiet" disabled={busy || (!!task && isLive(task.status))}
                onClick={() => {
                  if (confirm(`重置「${t.name}」的会话？会保留旧任务和长期说明，解除来源绑定，下次派活新开会话并重新统计费用。${t.interval_minutes ? "定时执行会暂停。" : ""}`)) {
                    setResetting(t.id);
                    void act(() => api.resetResident(t.id, t.task_id!)).finally(() => setResetting(undefined));
                  }
                }}>{resetting === t.id ? "重置中…" : "重置会话"}</button>}
              {t.task_id && <button className="btn btn-ghost" onClick={() => onPeek(t.task_id!)}>查看会话</button>}
              <button className="btn btn-primary" disabled={resetting === t.id || (!!task && isLive(task.status))} onClick={() => onLaunch(t)}><Play size={13} />
                {t.kind === "workflow" ? "运行工作流" : t.kind === "team" ? "交给团队" : task ? "继续派活" : "派活"}
              </button>
            </div>
          </article>;
        })}
        {kind === "runs" && <div className="run-filters">
          {templateID && <><span>工作流 · {flowName || "已移除"}</span>
            <button className="btn btn-ghost btn-sm" onClick={() => select("runs")}>显示全部工作流</button></>}
          {runID && !scoped.some((r) => r.id === runID) && <span role="alert">当前范围内找不到指定运行记录</span>}
          {conversation && <><span>仅看「{channel || conversation}」</span>
            <button className="btn btn-ghost btn-sm" onClick={() => select("runs")}>显示全部会话</button></>}
          <label className="template-check"><input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} />只看待确认</label>
        </div>}
        {kind === "runs" && !runs.length && <div className="library-empty"><Hedgehog mood="idle" size={64} />{pendingOnly ? "没有待确认的运行记录" : conversation ? "此会话还没有运行记录" : "还没有工作流运行记录"}
          <button className="btn btn-ghost" onClick={() => select("workflow")}>查看工作流</button></div>}
        {kind === "runs" && runs.map((r) => <RunRow key={r.id} r={r} busy={busy} display={display} onPeek={onPeek}
          phase={phase(r)} open={open} reload={load}
          act={(action) => act(() => api.workflowAction(r, action))} />)}
      </>}
    </div>
    {edit && data && <TemplateEditor {...edit} teams={teams} presets={data.presets} onClose={() => setEdit(undefined)} onSaved={() => { setEdit(undefined); load(); }} />}
  </div>;
}

const reviewReplyStore = createReviewReplyStore();

function RunRow({ r, display, busy, act, onPeek, phase, open, reload }: {
  r: WorkflowRun; display: (name?: string) => string; busy: boolean;
  phase?: keyof typeof TEAM_PHASE;
  open: (id: string) => void;
  reload: () => Promise<void>;
  act: (action: "confirm" | "retry" | "cancel" | "discard") => void; onPeek: (id: string) => void;
}) {
  useEffect(() => {
    if (r.state !== "draft") {
      reviewReplyStore(`workflow-reply:${r.id}`).syncRun(r.reply ?? "", r.revision, r.state);
    }
  }, [r.id, r.reply, r.revision, r.state]);
  const [label, tone] = phase && phase !== "done" ? [TEAM_PHASE[phase].label, TEAM_PHASE[phase].tone] : runStatus[r.state];
  return <article className="library-item">
    <div className="library-heading">
      <h2>{r.name}</h2><span className={`task-pill tone-${tone}`}>{label}</span>
      <span className="muted">{r.current}/{r.steps.length} 步 · {relTime(r.updated_at)}</span>
    </div>
    {r.scheduled_at && <div className="library-timer"><Clock3 size={14} />定时运行 · 计划于 {new Date(r.scheduled_at).toLocaleString()}</div>}
    {r.conversation_id && <div className="run-source">
      <div className="library-heading">
        <strong>{r.trigger ? `${r.trigger.title} · ${r.trigger.owner ? "飞书" : r.trigger.source}` : "来自会话"}</strong>
        {r.trigger && <span className="muted">{r.trigger.is_bot && "自动消息 · "}{r.trigger.sender} · {new Date(r.trigger.sent_at).toLocaleString()}</span>}
        <button type="button" className="btn btn-ghost btn-sm" aria-disabled={busy || undefined} onClick={() => { if (!busy) open(r.conversation_id!); }}>查看原会话</button>
      </div>
      {r.trigger && <blockquote>{r.trigger.text}</blockquote>}
      {r.trigger && r.current === 0 && r.state === "waiting" && <span>{r.trigger.owner ? "确认后由 Agent 处理本人指令并生成草稿。发送前需另行确认。" : "请核对外部消息和下方步骤。确认后将按节点权限执行。"}</span>}
    </div>}
    {r.instruction && <p>{r.instruction}</p>}
    <ol className="library-steps">
      {r.steps.map((step, i) => <li key={i} className={i === r.current ? "is-current" : ""}>
        <StepSummary step={step} display={display} onPeek={onPeek} />
        {step.task_id && <button className="btn btn-ghost btn-sm" onClick={() => onPeek(step.task_id!)}>{i === r.current && phase === "plan_ready" ? "查看并批准计划" : "查看任务"}</button>}
        {step.previous?.map((id, j) => <button className="btn btn-ghost btn-sm" key={id} onClick={() => onPeek(id)}>第 {j + 1} 次尝试</button>)}
        {step.output && <details><summary>查看结果</summary><pre className="tl-pre">{step.output}</pre></details>}
      </li>)}
    </ol>
    {r.state === "draft" && <ReviewReply run={r} busy={busy} open={open} reload={reload} />}
    {["sent", "sending", "uncertain"].includes(r.state) && <div className="run-source"><strong>回复正文</strong><blockquote>{r.reply}</blockquote></div>}
    {r.error && <p className="composer-err">{r.error}</p>}
    {r.delivery ? <a className="btn btn-primary" href={"#/dev?delivery=" + encodeURIComponent(r.id)}>查看 Meego 交付与确认</a> : <div className="library-actions">
      {r.state === "uncertain" && <button className="btn btn-ghost" disabled={busy} onClick={() => act("discard")}>已核实，归档</button>}
      {["running", "waiting", "failed"].includes(r.state) && <button disabled={busy} className="btn btn-ghost" onClick={() => {
        if (confirm("停止当前工作流及后续步骤？")) act("cancel");
      }}>取消工作流</button>}
      {r.state === "waiting" && <button disabled={busy} className="btn btn-primary" onClick={() => act("confirm")}>确认第 {r.current + 1} 步</button>}
      {r.state === "failed" && <button disabled={busy} className="btn btn-primary" onClick={() => act("retry")}>{r.steps[r.current]?.parallel ? "重试失败分支" : "重试当前步骤"}</button>}
    </div>}
  </article>;
}

function ReviewReply({ run, busy, open, reload }: {
  run: WorkflowRun; busy: boolean; open: (id: string) => void; reload: () => Promise<void>;
}) {
  const store = useMemo(() => reviewReplyStore(`workflow-reply:${run.id}`), [run.id]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const [conv, setConv] = useState<Conversation>();
  const [convStatus, setConvStatus] = useState<"loading" | "ok" | "error">("loading");
  const [convError, setConvError] = useState("");
  const [copyNote, setCopyNote] = useState("");
  const [checking, setChecking] = useState(false);
  const [reloading, setReloading] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  const convSeq = useRef(0);

  useEffect(() => {
    store.syncRun(run.reply ?? "", run.revision, run.state);
  }, [store, run.reply, run.revision, run.state]);

  const checkConversation = useCallback(async () => {
    if (!run.conversation_id) return undefined;
    const seq = ++convSeq.current;
    setChecking(true);
    setConvError("");
    try {
      const next = await api.conversation(run.conversation_id);
      if (seq !== convSeq.current) return undefined;
      setConv(next);
      setConvStatus("ok");
      store.syncContext(buildConversationWatermark(next));
      return next;
    } catch {
      if (seq !== convSeq.current) return undefined;
      setConvStatus("error");
      setConvError("原会话暂不可用，请重试检查或复制正文。");
      return undefined;
    } finally {
      if (seq === convSeq.current) setChecking(false);
    }
  }, [run.conversation_id, store]);

  useEffect(() => {
    void checkConversation();
    return () => { convSeq.current++; };
  }, [checkConversation, run.updated_at, run.revision]);

  useEffect(() => {
    if (state.confirming !== "none") {
      confirmBox.current?.focus({ preventScroll: true });
    }
  }, [state.confirming]);

  useEffect(() => {
    if (!copyNote) return;
    const timer = setTimeout(() => setCopyNote(""), 3000);
    return () => clearTimeout(timer);
  }, [copyNote]);

  const locked = busy || state.sending;
  const needsAck = state.contextChanged || state.revisionChanged;
  const destination = conv ? `${conv.title} · ${conv.source}` : run.conversation_id ?? "";
  const canSend = !!conv?.can_send && !locked && !state.uncertain && !needsAck && !!state.text.trim();

  const handleConfirmSend = async () => {
    if (locked || state.uncertain || !conv?.can_send || needsAck) return;
    const fresh = await checkConversation();
    if (!fresh) return;
    if (!fresh.can_send) {
      setConvError("当前会话已变为只读，无法发送，请复制正文。");
      store.cancelConfirm();
      return;
    }
    const afterCheck = store.snapshot();
    if (afterCheck.contextChanged || afterCheck.revisionChanged) {
      return;
    }
    const ticket = store.beginSend();
    if (!ticket) return;
    try {
      await api.workflowReply(run, ticket.text);
      ticket.finish();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : undefined;
      const message = e instanceof Error && e.message ? e.message : "发送结果未确认，请先核对原会话";
      ticket.finish({ error: message, status });
    } finally {
      await reload();
    }
  };

  const handleConfirmDiscard = async () => {
    if (locked || state.uncertain) return;
    const ticket = store.beginDiscard();
    if (!ticket) return;
    try {
      await api.workflowAction(run, "discard");
      ticket.finish();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : undefined;
      const message = e instanceof Error && e.message ? e.message : "操作结果未确认，请先刷新核对";
      ticket.finish({ error: message, status });
    } finally {
      await reload();
    }
  };

  const handleCopy = async () => {
    if (!state.text.trim()) return;
    try {
      await navigator.clipboard.writeText(state.text);
      setCopyNote("已复制正文");
    } catch {
      editor.current?.select();
      setCopyNote("无法访问剪贴板，已选中正文请手动复制");
    }
  };

  const handleRefreshStatus = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      await Promise.all([reload(), checkConversation()]);
    } finally {
      setReloading(false);
    }
  };

  return <div className="reply-review" aria-busy={state.sending || undefined}>
    <label className="template-field">回复至 {destination}{conv && !conv.can_send && " · 只读"}
      <textarea
        ref={editor}
        rows={4}
        value={state.text}
        readOnly={locked || state.uncertain}
        onChange={(e) => { store.edit(e.target.value); setCopyNote(""); }}
        placeholder="没有识别到明确的回复草稿，请核对上方结果后填写正文。"
      />
    </label>
    {run.trigger && conv?.can_send && <p className="handoff-hint">支持引用的渠道会直接回复触发消息。</p>}

    {convStatus === "error" && (
      <div className="reply-review-alert is-err" role="alert">
        <div>{convError}</div>
        <div className="reply-alert-actions">
          <button type="button" className="btn btn-ghost btn-sm" aria-disabled={checking || undefined}
            onClick={() => { if (!checking) void checkConversation(); }}>
            {checking ? "检查中…" : "重新检查"}
          </button>
        </div>
      </div>
    )}

    {needsAck && (
      <div className="reply-review-alert is-warn" role="alert">
        <div>
          {state.contextChanged
            ? `原会话有新消息（${state.latestSummary}），已保留你的草稿，请核对是否仍需发送。`
            : "工作流状态已更新，已保留你的草稿，请核对后再发送。"}
        </div>
        <div className="reply-alert-actions">
          {run.conversation_id && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => open(run.conversation_id!)}>查看原会话</button>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={() => {
            store.acknowledgeChanges(run.revision, conv ? buildConversationWatermark(conv) : undefined);
            editor.current?.focus({ preventScroll: true });
          }}>
            已核对，继续使用草稿
          </button>
        </div>
      </div>
    )}

    {state.uncertain && (
      <div className="reply-review-alert is-err" role="alert">
        <div>发送结果未确认，请先刷新状态或查看原会话，避免重复外发：{state.error}</div>
        <div className="reply-alert-actions">
          <button type="button" className="btn btn-primary btn-sm" aria-disabled={reloading || undefined}
            onClick={() => { if (!reloading) void handleRefreshStatus(); }}>
            {reloading ? "刷新中…" : "刷新核对状态"}
          </button>
          {run.conversation_id && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => open(run.conversation_id!)}>查看原会话</button>
          )}
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => {
            store.unlockUncertain();
            editor.current?.focus({ preventScroll: true });
          }}>
            已核对，解除锁定
          </button>
        </div>
      </div>
    )}

    {!state.uncertain && state.error && (
      <div className="reply-review-alert is-err" role="alert">{state.error}</div>
    )}

    {state.sending && <div className="reply-review-status" role="status">正在处理回复，请等待结果…</div>}
    {copyNote && <div className="reply-review-status" role="status">{copyNote}</div>}

    {state.confirming !== "none" && (
      <div
        ref={confirmBox}
        className="reply-confirm"
        role="group"
        tabIndex={-1}
        aria-label={state.confirming === "send" ? "确认发送回复" : "确认不发送"}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            store.cancelConfirm();
            editor.current?.focus({ preventScroll: true });
          }
        }}
      >
        {state.confirming === "send" ? (
          <>
            <strong>确认发送到「{destination}」？</strong>
            <div className="reply-confirm-meta">
              {run.trigger ? "将回复原触发消息 · " : ""}正文（{state.text.trim().length} 字）：{state.text.trim().slice(0, 80)}
              {state.text.trim().length > 80 ? "…" : ""}
            </div>
            <div className="reply-alert-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                store.cancelConfirm();
                editor.current?.focus({ preventScroll: true });
              }}>返回修改</button>
              <button type="button" className="btn btn-primary btn-sm" aria-disabled={locked || undefined}
                onClick={() => { if (!locked) void handleConfirmSend(); }}>
                {state.sending ? "发送中…" : "确认发出"}
              </button>
            </div>
          </>
        ) : (
          <>
            <strong>结束工作流并放弃发送？</strong>
            <div className="reply-confirm-meta">放弃后不会向「{destination}」发送任何消息，已编辑草稿将被清空。</div>
            <div className="reply-alert-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                store.cancelConfirm();
                editor.current?.focus({ preventScroll: true });
              }}>保留草稿</button>
              <button type="button" className="btn btn-primary btn-sm" aria-disabled={locked || undefined}
                onClick={() => { if (!locked) void handleConfirmDiscard(); }}>
                {state.sending ? "处理中…" : "确认不发送"}
              </button>
            </div>
          </>
        )}
      </div>
    )}

    <div className="library-actions">
      <button type="button" className="btn btn-ghost" aria-disabled={locked || state.uncertain || undefined}
        onClick={() => { if (!locked && !state.uncertain) store.requestConfirm("discard"); }}>
        不发送
      </button>
      <button type="button" className="btn btn-ghost" aria-disabled={!state.text.trim() || undefined}
        onClick={() => { void handleCopy(); }}>
        {copyNote === "已复制正文" ? "已复制" : "复制正文"}
      </button>
      {conv?.can_send && (
        <button type="button" className="btn btn-primary" aria-disabled={!canSend || undefined}
          onClick={() => { if (canSend) store.requestConfirm("send"); }}>
          {state.sending ? "发送中…" : "确认发送"}
        </button>
      )}
    </div>
  </div>;
}
