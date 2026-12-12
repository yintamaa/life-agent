import { Bot, Clock3, History, Pencil, Play, Plus, Trash2, Users, Workflow } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, isMock, subscribe } from "../api";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { STATUS, isLive } from "../lib/task";
import { relTime } from "../lib/time";
import type { AgentPreset, Task, Template, TemplateKind, WorkflowRun } from "../types";
import { TemplateEditor, templateLabel } from "./TemplateEditor";

const tabs = [
  { key: "resident", icon: Bot, label: templateLabel.resident, hint: "给常用的 Agent 留一个固定会话，随时续聊，也可以让它定时执行指令。" },
  { key: "team", icon: Users, label: "团队", hint: "选一位主 Agent 和执行成员。主 Agent 拆解目标，你确认计划后再并行派活。" },
  { key: "workflow", icon: Workflow, label: "工作流", hint: "把经常重复的任务排成步骤，让不同的 Agent 接力完成。每次运行单独记录。" },
  { key: "runs", icon: History, label: "运行记录", hint: "查看工作流的每一步，确认下一步或重试失败的步骤。" },
] as const;
type Tab = typeof tabs[number]["key"];
const runStatus = {
  running: ["运行中", "run"], waiting: ["待确认", "warn"], failed: ["失败", "err"],
  done: ["已完成", "ok"], cancelled: ["已取消", "off"],
};

export function AgentsPage({ tasks, onLaunch, onPeek, section, runID }: {
  tasks: Task[];
  onLaunch: (t: Template) => void;
  onPeek: (id: string) => void;
  section: string | null;
  runID: string | null;
}) {
  const tab = tabs.find((t) => t.key === (runID ? "runs" : section)) ?? tabs[0];
  const [data, setData] = useState<{ templates: Template[]; presets: AgentPreset[]; runs: WorkflowRun[] }>();
  const [edit, setEdit] = useState<{ kind: TemplateKind; initial?: Template }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const seq = useRef(0);
  const load = useCallback(async () => {
    const id = ++seq.current;
    try {
      const [templates, presets, runs] = await Promise.all([api.templates(), api.agents(), api.workflowRuns()]);
      if (id === seq.current) { setData({ templates, presets, runs }); setLoadError(""); }
    } catch (e) { if (id === seq.current) setLoadError((e as Error).message); }
  }, []);
  useEffect(() => {
    load();
    let tick: ReturnType<typeof setTimeout>;
    const unsub = subscribe(() => { clearTimeout(tick); tick = setTimeout(load, 500); });
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => { ++seq.current; clearTimeout(tick); clearInterval(timer); unsub(); };
  }, [load]);
  useEffect(() => { if (runID) load(); }, [runID, load]);
  const act = async (f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await f(); } catch (e) { setError((e as Error).message); }
    finally { await load(); setBusy(false); }
  };
  const display = (id?: string) => data?.presets.find((a) => a.name === id)?.title || id || "";
  const templates = data?.templates.filter((t) => t.kind === tab.key) ?? [];
  const waiting = data?.runs.filter((r) => r.state === "waiting").length ?? 0;
  const select = (key: Tab) => { setError(""); location.hash = "/agents?tab=" + key; };
  const runs = [...(data?.runs ?? [])].sort((a, b) => Number(b.id === runID) - Number(a.id === runID));
  const kind = tab.key;

  return <div className="page agents-page">
    <header className="page-head">
      <div className="page-title-row">
        <h1>Agent</h1>
        {isMock() && <span className="mock-tag">示例数据</span>}
        <div className="page-title-actions">
          {kind !== "runs" && <button className="btn btn-primary" disabled={!data?.presets.length} onClick={() => setEdit({ kind })}><Plus size={15} />新建{tab.label}</button>}
        </div>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(({ key, icon: Icon, label }) => <button key={key} role="tab" aria-selected={kind === key}
          className={`tab${kind === key ? " is-active" : ""}`} onClick={() => select(key)}>
          <Icon size={15} />{label}{key === "runs" && waiting > 0 && <span className="tab-count">{waiting}</span>}
        </button>)}
      </div>
    </header>
    <div className="agent-library" key={kind + runID}>
      {(loadError || error) && <div role="alert" className="notice">{loadError || error} <button className="btn btn-ghost" onClick={() => { setError(""); load(); }}>刷新</button></div>}
      {!data && !loadError && <p>加载中…</p>}
      {data && <>
        <p className="library-hint">{tab.hint}</p>
        {kind !== "runs" && !data.presets.length && <div className="library-empty">
          <Hedgehog mood="idle" size={64} /><strong>先配置 Agent 预设</strong>
          <span>在 config.yaml 的 agents 中指定节点、工作区和运行时，重启 hub 后即可创建。</span>
        </div>}
        {kind !== "runs" && !!data.presets.length && !templates.length && <div className="library-empty">
          <Hedgehog mood="idle" size={64} />
          <strong>还没有{tab.label}</strong>
          <span>{data.presets.length} 个预设，{data.presets.filter((p) => p.available).length} 个在线</span>
          <button className="btn btn-ghost" onClick={() => setEdit({ kind })}><Plus size={14} />创建第一个{tab.label}</button>
        </div>}
        {templates.map((t) => {
          const task = tasks.find((x) => x.id === t.task_id);
          const agent = data.presets.find((p) => p.name === t.agent);
          const status = task && STATUS[task.status];
          return <article className="library-item" key={t.id}>
            <div className="library-heading">
              <h2>{t.name}</h2>
              {status && <span className={`task-pill tone-${status.tone}`}>{status.label}</span>}
              {agent && !agent.available && <span className="task-pill tone-warn" title={agent.reason}>离线</span>}
              <div className="library-controls">
                <button className="btn btn-ghost btn-sm" title="编辑" aria-label={`编辑${t.name}`} onClick={() => setEdit({ kind: t.kind, initial: t })}><Pencil size={14} /></button>
                <button className="btn btn-ghost btn-sm" disabled={busy} title="删除" aria-label={`删除${t.name}`} onClick={() => {
                  if (confirm(`删除「${t.name}」？已启动的任务和运行记录会保留。`)) act(() => api.deleteTemplate(t.id));
                }}><Trash2 size={14} /></button>
              </div>
            </div>
            {t.kind === "resident" && <>
              <p>{display(t.agent)}{agent && ` · ${agent.node} / ${agent.workspace} · ${agent.runtime}`}</p>
              {task?.activity && <p>{task.activity}</p>}
              {!!t.interval_minutes && <div className="library-timer"><Clock3 size={14} />每 {t.interval_minutes} 分钟
                {t.paused ? " · 已暂停" : t.next_at ? " · 下次 " + new Date(t.next_at).toLocaleString() : ""}
                <button disabled={busy} className="btn btn-ghost btn-sm" onClick={() => act(() => api.schedule(t.id, !t.paused))}>{t.paused ? "恢复定时" : "暂停定时"}</button>
              </div>}
              {t.last_error && <p className="composer-err">{t.last_error}</p>}
            </>}
            {t.kind === "team" && <p>主 Agent · {display(t.agent)}　执行成员 · {t.members?.map(display).join("、")}</p>}
            {t.steps && <ol className="library-steps">{t.steps.map((s, i) => <li key={i}><strong>{display(s.agent)}</strong> · {s.instruction}{s.confirm && <span className="task-pill">执行前确认</span>}</li>)}</ol>}
            <div className="library-actions">
              {t.task_id && <button className="btn btn-ghost" onClick={() => onPeek(t.task_id!)}>查看会话</button>}
              <button className="btn btn-primary" disabled={!!task && isLive(task.status)} onClick={() => onLaunch(t)}><Play size={13} />
                {t.kind === "workflow" ? "运行工作流" : t.kind === "team" ? "交给团队" : task ? "继续派活" : "派活"}
              </button>
            </div>
          </article>;
        })}
        {kind === "runs" && !runs.length && <div className="library-empty"><Hedgehog mood="idle" size={64} />还没有工作流运行记录
          <button className="btn btn-ghost" onClick={() => select("workflow")}>查看工作流</button></div>}
        {kind === "runs" && runs.map((r) => <RunRow key={r.id} r={r} busy={busy} display={display} onPeek={onPeek}
          act={(action) => act(() => api.workflowAction(r, action))} />)}
      </>}
    </div>
    {edit && data && <TemplateEditor {...edit} presets={data.presets} onClose={() => setEdit(undefined)} onSaved={() => { setEdit(undefined); load(); }} />}
  </div>;
}

function RunRow({ r, display, busy, act, onPeek }: {
  r: WorkflowRun; display: (name: string) => string; busy: boolean;
  act: (action: "confirm" | "retry" | "cancel") => void; onPeek: (id: string) => void;
}) {
  const [label, tone] = runStatus[r.state];
  return <article className="library-item">
    <div className="library-heading">
      <h2>{r.name}</h2><span className={`task-pill tone-${tone}`}>{label}</span>
      <span className="muted">{r.current}/{r.steps.length} 完成 · {relTime(r.updated_at)}</span>
    </div>
    {r.instruction && <p>{r.instruction}</p>}
    <ol className="library-steps">
      {r.steps.map((step, i) => <li key={i} className={i === r.current ? "is-current" : ""}>
        <strong>{display(step.agent)}</strong> · {step.instruction}
        {step.task_id && <button className="btn btn-ghost btn-sm" onClick={() => onPeek(step.task_id!)}>查看任务</button>}
        {step.previous?.map((id, j) => <button className="btn btn-ghost btn-sm" key={id} onClick={() => onPeek(id)}>第 {j + 1} 次尝试</button>)}
        {step.output && <details><summary>查看结果</summary><pre className="tl-pre">{step.output}</pre></details>}
      </li>)}
    </ol>
    {r.error && <p className="composer-err">{r.error}</p>}
    <div className="library-actions">
      {r.state !== "done" && r.state !== "cancelled" && <button disabled={busy} className="btn btn-ghost" onClick={() => {
        if (confirm("停止当前工作流及后续步骤？")) act("cancel");
      }}>取消工作流</button>}
      {r.state === "waiting" && <button disabled={busy} className="btn btn-primary" onClick={() => act("confirm")}>确认第 {r.current + 1} 步</button>}
      {r.state === "failed" && <button disabled={busy} className="btn btn-primary" onClick={() => act("retry")}>重试当前步骤</button>}
    </div>
  </article>;
}
