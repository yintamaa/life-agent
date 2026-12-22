import { sendOnEnter } from "../packages/composer";
import { ActionDialog, useQueryRecovery } from "../packages/controls";
import "./new-session.css";
import { ArrowLeft, ArrowUp, SlidersHorizontal, Bot, LoaderCircle, Plus, Users, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ModelPicker, type ModelCatalog } from "../packages/model-picker";
import { api, ApiError, isMock, newOpKey, req } from "../api";
import { StepSummary } from "./WorkflowStep";
import { templateLabel } from "./TemplateEditor";
import { RUNTIME_LABEL } from "../lib/task";
import type { Conversation, NodeStatus, RuntimeName, Task, Template } from "../types";

type Attempt = { intent: string; key: string };
// Tab memory only. Do not mix message, personal or changed team contexts.
const teamDrafts = new Map<string, { text: string; attempt: Attempt | null }>();
const CUSTOM = "\u0000custom";
const EMPTY_NODES: NodeStatus[] = [];

async function readNodes() {
  try {
    return await api.nodes();
  } catch (e) {
    if (e instanceof ApiError && e.status === 503) {
      throw new Error("未启用 Agent 协同（config.yaml 里配置 node）");
    }
    throw e;
  }
}

/**
 * Create a task. With `conv`: "交给 Agent" from a conversation (recent history
 * goes along as context). Without: a standalone "新建任务" from 任务.
 * Pick a named agent preset (one tap on a phone) or 自定义 node/workspace/runtime.
 */
export function HandoffModal({ newSession, personalID, initialInstruction, conv, onClose, onCreated, template, onRun }: {
  newSession?: boolean;
  personalID?: string;
  initialInstruction?: string;
  template?: Template;
  onRun: (id: string) => void;
  conv?: Conversation;
  onClose: () => void;
  onCreated: (t: Task) => void;
}) {
  const [saved, setSaved] = useState<Template[]>(template ? [template] : []);
  const [selectedID, setSelectedID] = useState(template?.id || "");
  const selected = saved.find((s) => s.id === selectedID);
  const flow = selected?.kind === "workflow";
  const nodeQuery = useQueryRecovery("nodes", readNodes, 0, () => 0);
  const nodes: NodeStatus[] | null = nodeQuery.data ?? (nodeQuery.error ? EMPTY_NODES : null);
  const loadErr = nodeQuery.error ?? "";
  const nodeWaiting = nodeQuery.busy && !nodeQuery.slow;
  const presetQuery = useQueryRecovery(newSession ? null : "agents", api.agents, 0, () => 0);
  // A late retry must not insert target cards above a workspace being touched.
  const [collapsed, setCollapsed] = useState(false);
  const presets = collapsed ? undefined : presetQuery.data;
  const goal = useRef<HTMLTextAreaElement>(null);
  const workspaceSelect = useRef<HTMLSelectElement>(null);
  const presetList = useRef<HTMLDivElement>(null);
  const nodeRetryButton = useRef<HTMLButtonElement>(null);
  const wasNodeRecovering = useRef(false);
  const draftKey = template?.kind === "team" && !personalID && !conv && !initialInstruction
    ? JSON.stringify([template.id, template.agent, template.members]) : "";
  const draft = teamDrafts.get(draftKey);
  const [instruction, setInstruction] = useState(initialInstruction || draft?.text || "");
  const [choice, setChoice] = useState(newSession ? CUSTOM : ""); // preset name or CUSTOM
  const [model, setModel] = useState("");
  const [target, setTarget] = useState(""); // "node\u0000workspace"
  const [runtime, setRuntime] = useState<RuntimeName>("codex");
  const [ctxN, setCtxN] = useState(30);
  const [team, setTeam] = useState(false);
  // Comparing leads must not transfer auto-start or change an unchanged retry.
  const [autoStartLead, setAutoStartLead] = useState<string | null>(null);
  const autoStart = team && !selected && autoStartLead === choice;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const attempt = useRef<Attempt | null>(draft?.attempt ?? null);
  const submitting = useRef(false);
  const submitButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    const button = submitButton.current;
    if ((busy || err) && (!active || active === document.body || active === button?.closest("dialog"))) {
      button?.focus();
    }
  }, [busy, err]);

  function dismiss() {
    if (draftKey && instruction.trim()) teamDrafts.set(draftKey, { text: instruction, attempt: attempt.current });
    else teamDrafts.delete(draftKey);
    onClose();
  }
  function discard() {
    teamDrafts.delete(draftKey);
    onClose();
  }

  useEffect(() => {
    if (!newSession && (!template || template.kind === "workflow")) {
      api.templates().then((items) => setSaved(personalID ? items.filter(item => item.kind === "team") : template ? [template, ...items.filter((item) => item.kind === "team")] : items)).catch(() => {});
    }
  }, [template, personalID, newSession]);

  // Only a successful list may supply a default. Keep an explicit fallback on retry.
  useEffect(() => {
    if (choice || !presets) return;
    setChoice(presets.find((p) => p.available)?.name ?? CUSTOM);
  }, [presets, choice]);

  const options = useMemo(() => (nodes ?? []).filter((n) => n.online && n.info).flatMap((n) =>
    n.info!.workspaces.map((w) => ({ key: `${n.name}\u0000${w.name}`, node: n, ws: w }))), [nodes]);
  useEffect(() => { if (!target && options.length) setTarget(options[0].key); }, [options, target]);
  const chosen = options.find((o) => o.key === target);
  const loadModels = useCallback((signal: AbortSignal) => {
    if (isMock() || !chosen) return Promise.resolve<ModelCatalog>({});
    const query = new URLSearchParams({ node: chosen.node.name, workspace: chosen.ws.name, runtime });
    return req<ModelCatalog>("/api/session/models?" + query, { signal });
  }, [chosen, runtime]);
  const runtimes = (chosen?.node.info?.runtimes ?? []).filter((r) => !r.error);
  useEffect(() => {
    if (runtimes.length && !runtimes.some((r) => r.name === runtime)) setRuntime(runtimes[0].name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, nodes]);

  // A team lead must be a preset (the hub briefs it with the other presets).
  useEffect(() => {
    if (team && choice === CUSTOM) setChoice(presets?.find((p) => p.available)?.name ?? "");
  }, [team, choice, presets]);
  const custom = choice === CUSTOM && !team;
  const preset = presets?.find((p) => p.name === choice);
  useLayoutEffect(() => {
    if (selected || newSession || !choice) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== submitButton.current?.closest("dialog")) return;
    const workspace = workspaceSelect.current;
    const checked = presetList.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]:enabled');
    (custom && workspace && !workspace.disabled ? workspace : checked ?? goal.current)?.focus();
  }, [choice, custom, selected, newSession, presets]);
  const effRuntime = custom ? runtime : preset?.runtime;
  const wrongSource = selected?.single_conversation && !selected.usage?.closed && selected.bound_conversation_id && conv && conv.id !== selected.bound_conversation_id;
  const ready = selected ? !wrongSource : custom ? !!chosen && runtimes.some(r => r.name === runtime) : !!preset?.available;
  const showNewNodeBanner = !!(nodeQuery.error || nodeQuery.slow || (nodeQuery.retrying && nodeQuery.busy) || (nodes && !ready));
  const showDialogNodeBanner = !!(nodeQuery.error || nodeQuery.slow || (nodeQuery.retrying && nodeQuery.busy));

  useLayoutEffect(() => {
    const recovering = newSession ? showNewNodeBanner : showDialogNodeBanner;
    if (recovering) {
      wasNodeRecovering.current = true;
      return;
    }
    if (!wasNodeRecovering.current) return;
    wasNodeRecovering.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || active === nodeRetryButton.current) {
      if (newSession) goal.current?.focus();
      else (custom && workspaceSelect.current && !workspaceSelect.current.disabled ? workspaceSelect.current : goal.current)?.focus();
    }
  }, [newSession, showNewNodeBanner, showDialogNodeBanner, custom]);

  // Background preset/node loading can change hidden controls during a retry.
  // Only the submitted payload identifies the operation.
  function keyFor(payload: object) {
    const intent = JSON.stringify(payload);
    if (attempt.current?.intent !== intent) attempt.current = { intent, key: newOpKey() };
    return attempt.current.key;
  }

  const submit = async () => {
    if (!ready || (!flow && !instruction.trim()) || busy || submitting.current) return;
    submitting.current = true;
    setBusy(true); setErr("");
    try {
      if (flow) {
        const run = await api.startWorkflow(selected.id, instruction.trim(), keyFor({ workflow: selected.id, instruction: instruction.trim(), conversation: conv?.id }), conv?.id);
        onRun(run.id);
        return;
      }
      const base = {
        personal_id: personalID,
        instruction: instruction.trim(),
        ...(conv ? { conversation_id: conv.id, context_messages: ctxN } : {}),
        ...(!selected && team ? { team: true, auto_start: autoStart } : {}),
      };
      const body = selected
        ? { ...base, ...(selected.kind === "team" ? { team_id: selected.id } : { resident_id: selected.id }) }
        : custom
        ? { ...base, node: chosen!.node.name, workspace: chosen!.ws.name, runtime, ...(model ? { model } : {}) }
        : { ...base, agent: preset!.name };
      const t = await api.createTask(body, keyFor(body));
      teamDrafts.delete(draftKey);
      if (!newSession || goal.current?.isConnected) onCreated(t);
    } catch (e) {
      // Server answered → that key is spent; network error → keep it for a safe retry.
      if (e instanceof ApiError && e.status !== 409) attempt.current = null;
      setErr(e instanceof ApiError && e.status === 409 ? "任务正在创建中，请稍候" : (e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const noNode = nodes !== null && options.length === 0;
  const title = template ? template.name : conv ? "交给 Agent" : "新建任务";
  const recipient = selected?.name || (custom ? [RUNTIME_LABEL[runtime], chosen?.ws.name, model].filter(Boolean).join(" · ")
    : preset?.title || preset?.name);
  const display = (id?: string) => presetQuery.data?.find(p => p.name === id)?.title || id;
  const targetFields = <>
                  <label>
                    <span>节点 / 工作区</span>
                    <select ref={workspaceSelect} value={target} onChange={(e) => { setModel(""); setTarget(e.target.value); }} disabled={busy || noNode}>
                      {noNode && <option>没有在线节点</option>}
                      {options.map((o) => <option key={o.key} value={o.key}>{o.node.name} / {o.ws.name}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>运行工具</span>
                    <select value={runtime} onChange={(e) => { setModel(""); setRuntime(e.target.value as RuntimeName); }} disabled={busy || !runtimes.length}>
                      {!runtimes.length && <option>暂无可用工具</option>}
                      {runtimes.map((r) => <option key={r.name} value={r.name}>{RUNTIME_LABEL[r.name] ?? r.name}</option>)}
                    </select>
                  </label>
  </>;
  if (newSession) return (
    <section className="new-session" aria-label="新建会话" aria-busy={busy}>
      <header><button className="btn btn-quiet" disabled={busy} onClick={onClose} aria-label="返回"><ArrowLeft size={18}/></button>新会话</header>
      <div className="first-message">
        {showNewNodeBanner && (
          <div role="status" className="new-session-node">
            <span>
              {nodeWaiting ? "正在连接工作区…"
                : nodeQuery.slow ? "连接工作区时间较长，可中止并重试"
                : loadErr ? `${loadErr}${nodeQuery.failures && nodeQuery.failures > 1 ? `（第 ${nodeQuery.failures} 次失败）` : ""}`
                : noNode ? "没有在线工作区" : "当前工作区暂无可用工具"}
            </span>
            <button
              ref={nodeRetryButton}
              type="button"
              className="btn btn-quiet"
              disabled={busy}
              aria-disabled={nodeWaiting || undefined}
              onClick={() => { if (!nodeWaiting) void nodeQuery.retry(); }}
            >
              {nodeWaiting ? "重连中…" : nodeQuery.slow ? "中止并重试" : "重新连接"}
            </button>
          </div>
        )}
        {err && <div role="alert" className="composer-err">{err}</div>}
        <textarea ref={goal} autoFocus aria-label="第一条消息" placeholder="输入消息…" readOnly={busy}
          rows={2} value={instruction} onChange={e => setInstruction(e.target.value)}
          onKeyDown={e => sendOnEnter(e, submit)} title="Enter 发送，Shift+Enter 换行" />
        <div className="first-tools">
          <details>
            <summary title="会话设置"><SlidersHorizontal size={15}/><span>{recipient || "会话设置"}</span></summary>
            <div className="handoff-grid no-ctx">
              {targetFields}
              {chosen && runtimes.some(r => r.name === runtime) &&
                <ModelPicker disabled={busy} key={target + runtime} load={loadModels} value={model} onChange={setModel}/>}
            </div>
          </details>
          <button ref={submitButton} className="btn btn-primary" aria-label={busy ? "发送中" : "发送"}
            disabled={!ready || !instruction.trim()} aria-disabled={busy || undefined} onClick={submit}>
            {busy ? <LoaderCircle size={18}/> : <ArrowUp size={19}/>}
          </button>
        </div>
      </div>
    </section>
  );
  return (
    <ActionDialog className="handoff" title={title} busy={busy} onDismiss={dismiss}>
        <div className="handoff-head">
          {selected?.kind === "team" ? <Users size={19} /> : conv ? <Bot size={16} /> : <Plus size={16} />} <span>{title}</span>
          {conv && <span className="muted handoff-src">· {conv.title}</span>}
          <button className="handoff-x" disabled={busy} onClick={dismiss} aria-label="关闭" title={draftKey ? "关闭并在此页保留草稿" : "关闭"}><X size={16} /></button>
        </div>
        <div className="handoff-body">
          {personalID && <small className="muted">确认后创建关联任务。只发送下方指令，待办由你手动完成。</small>}
          <textarea ref={goal} data-initial-focus aria-label="任务目标" readOnly={busy} rows={4} value={instruction} onChange={(e) => setInstruction(e.target.value)}
            placeholder={selected?.kind === "team" ? "希望团队完成什么？写下目标和验收要求…" : flow ? "本次运行的目标或补充信息（可选）" : conv ? "帮我排查这个告警 / 按群里的需求改代码并起草回复" : "要 Agent 做什么？例如：给 README 补一段快速开始"}
            title={flow ? undefined : "Enter 提交，Shift+Enter 换行"}
            onKeyDown={e => { if (!flow || e.metaKey || e.ctrlKey) sendOnEnter(e, submit); }} />

          {!template && saved.length > 0 && <label className="template-field">派给
            <select disabled={busy} value={selectedID} onChange={(e) => {
              setAutoStartLead(null);
              setSelectedID(e.target.value);
            }}>
              <option value="">临时任务</option>
              {saved.map((s) => <option key={s.id} value={s.id}>{templateLabel[s.kind]} · {s.name}</option>)}
            </select>
          </label>}
          {selected && <div className="saved-target">
            {selected.kind === "team" ? <div className="handoff-team">
              <span>主持　{display(selected.agent)}</span>
              <span>执行　{selected.members?.map(display).join("、")}</span>
              <strong>你确认计划后，成员才会开始执行。</strong>
            </div>
              : selected.kind === "resident" ? <>{`常驻 Agent · ${display(selected.agent)}。`}
                {wrongSource ? <span className="composer-err">已绑定其他会话，请选择另一个 Agent 或先重置会话。</span>
                  : selected.single_conversation ? "只允许绑定一个聊天来源，个人派活和定时任务共享此上下文。"
                  : "各次派活共享上下文，跨渠道派活前请确认信息可以共享。"}</>
              : <ol className="library-steps">{selected.steps?.map((s, i) => <li key={i}><StepSummary step={s} teams={saved} /></li>)}</ol>}
          </div>}
          {!selected && !presets && (
            <div>
              <span role="status">{presetQuery.slow ? "读取预设时间较长，可重试或改用自定义" : presetQuery.busy ? "正在读取 Agent 预设…" :
                presetQuery.data ? (presetQuery.data.length ? "预设已恢复，仍用自定义" : "暂无预设，仍用自定义") :
                `预设读取失败（第 ${presetQuery.failures} 次）${custom ? "，仍用自定义" : ""}`}</span>
              {(presetQuery.error || presetQuery.slow || collapsed) && <div>
                {presetQuery.data ? <button type="button" className="btn btn-ghost" disabled={busy || !presetQuery.data.length}
                  onClick={() => setCollapsed(false)}>展开预设</button> :
                <button type="button" className="btn btn-ghost" disabled={busy}
                  aria-disabled={presetQuery.busy && !presetQuery.slow} onClick={() => void presetQuery.retry()}>
                  {presetQuery.busy && !presetQuery.slow ? "重试中…" : "重试预设"}
                </button>}
                {!custom && <button type="button" className="btn btn-quiet" disabled={busy || noNode}
                  onClick={() => { setCollapsed(true); setChoice(CUSTOM); }}>改用自定义</button>}
              </div>}
            </div>
          )}
          {!selected && presets && presets.length > 1 && (
            <div className="team-toggle">
              <label className="team-switch">
                <input type="checkbox" disabled={busy} checked={team} onChange={(e) => {
                  setTeam(e.target.checked);
                  if (!e.target.checked) setAutoStartLead(null);
                }} />
                <Users size={14} /> <span>团队模式</span>
                <span className="muted">主 Agent 先拆解，再分派给多台机器上的 Agent 并行做</span>
              </label>
            </div>
          )}

          {!selected && presets && presets.length > 0 && team && <div className="preset-caption">谁来当主 Agent（在它的机器上调研、拆解）</div>}
          {!selected && presets && presets.length > 0 && (
            <div ref={presetList} className="preset-list" role="radiogroup" aria-label="Agent">
              {presets.map((p) => (
                <button key={p.name} role="radio" aria-checked={choice === p.name} disabled={busy || !p.available}
                  className={`preset${choice === p.name ? " is-on" : ""}`} onClick={() => setChoice(p.name)}
                  title={p.available ? p.instructions || undefined : p.reason}>
                  <span className="preset-title">{p.title || p.name}</span>
                  <span className="preset-meta">
                    {p.available ? `${p.node} · ${p.workspace} · ${RUNTIME_LABEL[p.runtime] ?? p.runtime}` : p.reason}
                  </span>
                </button>
              ))}
              {!team && (
                <button role="radio" disabled={busy} aria-checked={custom} className={`preset${custom ? " is-on" : ""}`} onClick={() => setChoice(CUSTOM)}>
                  <span className="preset-title">自定义</span>
                  <span className="preset-meta">自选节点、工作区和运行时</span>
                </button>
              )}
            </div>
          )}

          {team && !selected && (
            <label className="team-switch">
              <input type="checkbox" disabled={busy || !preset?.available} checked={autoStart}
                onChange={(e) => setAutoStartLead(e.target.checked ? choice : null)} />
              <span>计划出来后直接开始（不等我确认）</span>
            </label>
          )}
          {!flow && ((!selected && custom) || conv) && (
            <div className={`handoff-grid${conv ? "" : " no-ctx"}${custom ? "" : " ctx-only"}`}>
              {!selected && custom && (
                <>
                  {targetFields}
                </>
              )}
              {conv && (
                <label>
                  <span>带上最近消息</span>
                  <input type="number" disabled={busy} min={1} max={200} value={ctxN} onChange={(e) => setCtxN(Math.max(1, Math.min(200, Number(e.target.value) || 0)))} />
                </label>
              )}
            </div>
          )}
          <p className="handoff-hint">
            {!selected && team && <>
              <span role="status" style={{ overflowWrap: "anywhere" }}>
                {autoStart ? `${display(choice)} 出计划后将直接分派。` : "计划推送给你，确认后才分派。"}
                {autoStartLead && !autoStart && `切回 ${display(autoStartLead)} 会恢复直接开始。`}
              </span>
              子任务遵循各自运行时的权限设置，全部结束后自动交回主 Agent 汇总。
            </>}
            {selected ? "执行沿用各节点的权限设置。" : effRuntime === "agy" ? "Antigravity CLI 使用终端沙箱和本机权限设置，不向此处推送逐步审批。" : team ? "" : effRuntime === "codex"
              ? "Codex 在 workspace-write 沙箱里运行（只能写任务工作区、默认不联网），不逐步审批。"
              : "有副作用的操作会推送审批；只读工具、工作区内改文件、白名单命令自动放行。"}
            {conv ? flow ? " 最近 30 条消息会发给第一步的模型，后续步骤会收到上一步结果。" : " 会话内容会作为上下文发给模型。" : ""}
          </p>
          {showDialogNodeBanner && (
            <div role="status" className="composer-err handoff-err handoff-node-retry">
              <span>
                {nodeWaiting ? "正在重新读取节点…"
                  : nodeQuery.slow ? "读取节点时间较长，可中止并重试"
                  : `${loadErr}${nodeQuery.failures && nodeQuery.failures > 1 ? `（第 ${nodeQuery.failures} 次失败）` : ""}`}
              </span>
              <button
                ref={nodeRetryButton}
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                aria-disabled={nodeWaiting || undefined}
                onClick={() => { if (!nodeWaiting) void nodeQuery.retry(); }}
              >
                {nodeWaiting ? "重试中…" : nodeQuery.slow ? "中止并重试" : "重试节点"}
              </button>
            </div>
          )}
          {err && <div role="alert" className="composer-err handoff-err">{err}</div>}
        </div>
        <div className="handoff-foot">
          <button className="btn btn-quiet" disabled={busy} onClick={discard}>{draftKey && instruction.trim() ? "放弃草稿" : "取消"}</button>
          {busy && <span className="handoff-progress" role="status">
            <LoaderCircle size={16} aria-hidden="true" />
            <span title={recipient}>{recipient}</span>
          </span>}
          <button ref={submitButton} className="btn btn-primary" disabled={!ready || (!flow && !instruction.trim())}
            aria-disabled={busy || undefined} onClick={submit}
            title={!ready ? (custom ? (chosen ? "暂无可用工具" : "没有在线节点") : preset?.reason ?? "选择一个 Agent") : flow ? "Ctrl / ⌘ + Enter" : "Enter 提交，Shift+Enter 换行"}>
            {busy ? "创建中…" : flow ? "运行工作流" : selected?.kind === "team" ? "生成计划" : selected ? "派活" : team ? (autoStart ? "生成计划并执行" : "生成计划待确认") : conv ? "交给 Agent" : "创建"}
          </button>
        </div>
    </ActionDialog>
  );
}
