import { messageText } from "../packages/message-display";
import { pairedPhone } from "../packages/phone";
import { PairingLink } from "../packages/desk";
import { ActionMenu } from "../packages/controls";
import { Bot, ChartColumn, Clock3, History, Pencil, Play, Plus, Trash2, Users, Workflow } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, newOpKey, subscribe } from "../api";
import { actionName, ConfirmInputs, PackLauncher, StepLabel } from "../packages/workflow-packs";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { StepSummary } from "./WorkflowStep";
import { Md } from "../lib/md";
import { RuleInfo } from "./MessageRules";
import { RUNTIME_LABEL, STATUS, TEAM_PHASE, isLive } from "../lib/task";
import { UsagePanel } from "../packages/usage";
import { relTime } from "../lib/time";
import type { AgentPreset, Conversation, MessageRule, Task, Template, TemplateKind, WorkflowRun } from "../types";
import { TemplateEditor, templateLabel } from "./TemplateEditor";

const tabs = [
  { key: "resident", icon: Bot, label: templateLabel.resident, hint: "给常用的 Agent 留一个固定会话，随时续聊，也可以让它定时执行指令。" },
  { key: "team", icon: Users, label: "团队", hint: "写下目标，团队自动拆解、执行并汇总。也可以先看计划。" },
  { key: "workflow", icon: Workflow, label: "工作流", hint: "按步骤安排 Agent 和团队接力。要用新消息触发，请在对应会话打开「消息规则」。" },
  { key: "runs", icon: History, label: "运行记录", hint: "查看工作流的每一步，确认下一步或重试失败的步骤。" },
  { key: "usage", icon: ChartColumn, label: "用量统计", hint: "" },
] as const;
const packStorage = () => window.localStorage;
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
  const showingUsage = tab.key === "usage";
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
    if (showingUsage) return;
    setData(undefined); setPendingOnly(false);
    load();
    let tick: ReturnType<typeof setTimeout>;
    const unsub = subscribe(() => { clearTimeout(tick); tick = setTimeout(load, 500); });
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => { ++seq.current; clearTimeout(tick); clearInterval(timer); unsub(); };
  }, [load, showingUsage]);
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
        <div className="page-title-actions">
          {kind !== "runs" && kind !== "usage" && (templates.length > 0 || kind === "workflow") && <button className="btn btn-ghost" disabled={!data?.presets.length} onClick={() => setEdit({ kind })}><Plus size={15} />新建{tab.label}</button>}
        </div>
        <PairingLink/>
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
    {kind === "usage" ? <div className="agent-library" key={kind}>
      <UsagePanel load={api.usage} quota={api.quota} names={RUNTIME_LABEL}/>
    </div> : <div className="agent-library" key={kind + runID}>
      {(loadError || error) && <div role="alert" className="notice">{loadError || error} <button className="btn btn-ghost" onClick={() => { setError(""); load(); }}>刷新</button></div>}
      {!data && !loadError && <p>加载中…</p>}
      {data && <>
        <p className="library-hint">{tab.hint}</p>
        {kind === "workflow" && (pairedPhone() ? <p>请在电脑工作台的「工作流」中管理业务流程包。手机可查看运行记录。</p> : <PackLauncher storage={packStorage} list={api.packs} preview={api.previewPack} start={api.startPack}
          newKey={newOpKey} onRun={id => { location.hash = "/agents?tab=runs&run=" + encodeURIComponent(id); }}/>)}
        {kind === "workflow" && <article className="library-item"><div className="library-heading"><h2>Meego 需求交付</h2><a className="btn btn-ghost" href="#/dev?delivery=new">从需求开始</a></div><p>写方案、独立评审、开发、测试与受保护的 MR 合入。方案和合入版本由你确认。</p></article>}
        {kind !== "runs" && !data.presets.length && <div className="library-empty">
          <Hedgehog mood="idle" size={64} /><strong>{kind === "workflow" ? "自建 Agent 工作流需要预设，电脑端可直接使用模拟流程包" : "暂时没有可用的 Agent"}</strong>
          <span>检查项目和工具的登录状态。源码首次启动后，通过检查的工具会自动出现在这里。</span>
          <a className="btn btn-primary" href="#/settings?setup=agent">检查 AI 工具与项目</a>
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
              {t.notes && <details className="resident-notes"><summary>长期说明{t.assistant_role && ` · 团队分工 / ${t.assistant_role === "reviewer" ? "只读复核" : "执行"}`}</summary><p>{t.notes}</p></details>}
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
          phase={phase(r)} open={open} send={(text) => act(() => api.workflowReply(r, text))}
          act={(action) => act(() => api.workflowAction(r, action))} />)}
      </>}
    </div>}
    {edit && data && <TemplateEditor {...edit} teams={teams} presets={data.presets} onClose={() => setEdit(undefined)} onSaved={() => { setEdit(undefined); load(); }} />}
  </div>;
}

function RunRow({ r, display, busy, act, onPeek, phase, open, send }: {
  r: WorkflowRun; display: (name?: string) => string; busy: boolean;
  phase?: keyof typeof TEAM_PHASE;
  open: (id: string) => void;
  send: (text: string) => void;
  act: (action: "confirm" | "retry" | "cancel" | "discard") => void; onPeek: (id: string) => void;
}) {
  const [label, tone] = phase && phase !== "done" ? [TEAM_PHASE[phase].label, TEAM_PHASE[phase].tone] : runStatus[r.state];
  return <article className="library-item">
    <div className="library-heading">
      <h2>{r.name}</h2><span className={`task-pill tone-${tone}`}>{label}</span>
      <span className="muted">{r.current}/{r.steps.length} 步 · {relTime(r.updated_at)}</span>
    </div>
    {r.scheduled_at && <div className="library-timer"><Clock3 size={14} />定时运行 · 计划于 {new Date(r.scheduled_at).toLocaleString()}</div>}
    {r.pack && <>
      <p>{r.pack.plan.example_only && "模拟运行 · "}{r.pack.plan.space_id} / {r.pack.plan.environment} · {r.pack.plan.flow} · 绑定 v{r.pack.plan.revision}</p>
      <details><summary>本次输入</summary><pre className="tl-pre">{JSON.stringify(r.pack.inputs, null, 2)}</pre></details>
      {r.pack.result && <div className="run-source"><strong>流程结果</strong><pre className="tl-pre">{r.pack.result}</pre></div>}
    </>}
    {r.conversation_id && <div className="run-source">
      <div className="library-heading">
        <strong>{r.trigger ? `${r.trigger.title} · ${r.trigger.owner ? "飞书" : r.trigger.source}` : "来自会话"}</strong>
        {r.trigger && <span className="muted">{r.trigger.is_bot && "自动消息 · "}{r.trigger.sender} · {new Date(r.trigger.sent_at).toLocaleString()}</span>}
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => open(r.conversation_id!)}>查看原会话</button>
      </div>
      {r.trigger && <blockquote>{r.trigger.source === "extension:larkx:larkx" || r.trigger.source?.startsWith("feishu:") ? messageText(r.trigger.text) : r.trigger.text}</blockquote>}
      {r.trigger && r.current === 0 && r.state === "waiting" && <span>{r.trigger.owner ? "确认后由 Agent 处理本人指令并生成草稿。发送前需另行确认。" : "请核对外部消息和下方步骤。确认后将按节点权限执行。"}</span>}
    </div>}
    {r.instruction && <p>{r.instruction}</p>}
    <ol className="library-steps">
      {r.steps.map((step, i) => <li key={i} className={i === r.current ? "is-current" : ""}>
        {r.pack ? <><StepLabel step={r.pack.plan.steps[i]}/>{typeof r.pack.plan.steps[i].args?.instruction === "string" && <p>{step.instruction}</p>}</> : <StepSummary step={step} display={display} onPeek={onPeek} />}
        {step.task_id && (!r.pack || r.pack.plan.steps[i].provider === "native.agent@1") && <button className="btn btn-ghost btn-sm" onClick={() => onPeek(step.task_id!)}>{i === r.current && phase === "plan_ready" ? "查看并批准计划" : "查看任务"}</button>}
        {!r.pack && step.previous?.map((id, j) => <button className="btn btn-ghost btn-sm" key={id} onClick={() => onPeek(id)}>第 {j + 1} 次尝试</button>)}
        {step.output && <details><summary>查看结果</summary><Md text={step.fields?.text ?? step.output}/></details>}
      </li>)}
    </ol>
    {r.pack && r.state === "waiting" && <ConfirmInputs pack={r.pack} current={r.current} steps={r.steps}/>}
    {r.state === "draft" && <ReviewReply run={r} busy={busy} send={send} discard={() => act("discard")} />}
    {["sent", "sending", "uncertain"].includes(r.state) && <div className="run-source"><strong>回复正文</strong><blockquote>{r.reply}</blockquote></div>}
    {r.error && <p className="composer-err">{r.error}</p>}
    {r.pack && pairedPhone() ? <p>流程包的确认、取消和重试请在电脑工作台操作。</p> :
      r.delivery ? <a className="btn btn-primary" href={"#/dev?delivery=" + encodeURIComponent(r.id)}>查看 Meego 交付与确认</a> : <div className="library-actions">
      {r.state === "uncertain" && <button className="btn btn-ghost" disabled={busy} onClick={() => act("discard")}>已核实，归档</button>}
      {["running", "waiting", "failed"].includes(r.state) && <CancelRun key={r.id + r.revision} busy={busy} cancel={() => act("cancel")} />}
      {r.state === "waiting" && <button disabled={busy} className="btn btn-primary" onClick={() => act("confirm")}>{r.pack ? "确认" + actionName(r.pack.plan.steps[r.current]) : `确认第 ${r.current + 1} 步`}</button>}
      {r.state === "failed" && <button disabled={busy} className="btn btn-primary" onClick={() => act("retry")}>{r.steps[r.current]?.parallel ? "重试失败分支" : "重试当前步骤"}</button>}
    </div>}
  </article>;
}

function CancelRun({ busy, cancel }: { busy: boolean; cancel: () => void }) {
  const [checking, setChecking] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  function close() {
    setChecking(false);
    toggle.current?.focus();
  }
  return <span onKeyDown={event => { if (checking && event.key === "Escape") { event.stopPropagation(); close(); } }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setChecking(false); }}>
    <button ref={toggle} disabled={busy} className="btn btn-ghost" aria-expanded={checking} onClick={() => setChecking(!checking)}>
      {checking ? "返回" : "取消工作流"}
    </button>
    {checking && <span role="group" aria-label="确认取消工作流">
      停止当前及后续步骤？已完成的操作会保留。
      <button disabled={busy} className="btn btn-ghost" onClick={cancel}>确认停止</button>
    </span>}
  </span>;
}

function ReviewReply({ run, busy, send, discard }: {
  run: WorkflowRun; busy: boolean; send: (text: string) => void; discard: () => void;
}) {
  const [text, setText] = useState(run.reply ?? "");
  const [conv, setConv] = useState<Conversation>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    api.conversation(run.conversation_id!).then((c) => { if (live) setConv(c); })
      .catch(() => { if (live) setError("原会话暂不可用，仍可复制正文。"); });
    return () => { live = false; };
  }, [run.conversation_id]);
  const destination = conv && `${conv.title} · ${conv.source}`;
  return <div className="reply-review">
    <label className="template-field">回复至 {destination ?? run.conversation_id}{conv && !conv.can_send && " · 只读"}
      <textarea rows={4} value={text} disabled={busy} onChange={(e) => { setText(e.target.value); setCopied(false); }}
        placeholder="没有识别到明确的回复草稿，请核对上方结果后填写正文。" />
    </label>
    {run.trigger && conv?.can_send && <p className="handoff-hint">支持引用的渠道会直接回复触发消息。</p>}
    {error && <span role="alert">{error}</span>}
    <div className="library-actions">
      <button className="btn btn-ghost" disabled={busy} onClick={() => { if (confirm("结束工作流并放弃发送？")) discard(); }}>不发送</button>
      <button className="btn btn-ghost" disabled={!text.trim()} onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopied(true); }
        catch { setError("无法访问剪贴板，请选中正文手动复制。"); }
      }}>{copied ? "已复制" : "复制正文"}</button>
      {conv?.can_send && <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => {
        if (confirm(`发送到「${destination}」？\n\n${text.trim()}`)) send(text.trim());
      }}>确认发送</button>}
    </div>
  </div>;
}
