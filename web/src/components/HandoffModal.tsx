import { tr } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { dispatchChoice, type DispatchChoice } from "../packages/team-dispatch";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { queueKey, sendOnEnter } from "../packages/composer";
import { ActionDialog, useConfirmation, useQueryRecovery } from "../packages/controls";
import "./new-session.css";
import { ArrowLeft, ArrowUp, Eraser, Bot, LoaderCircle, Plus, Users, X } from "lucide-react";
import { RuntimeTools, toolTarget } from "./RuntimeTools";
import { workspaceNotice } from "../packages/onboarding/checks";
import { inProject, runtimeRows } from "../packages/runtime-picker/choices";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChoiceMenu, ModelPicker, EffortPicker } from "../packages/model-picker";
import { reasoningSettings, useSessionCatalog } from "./useSessionCatalog";
import { newDraftKey, useTaskDraft } from "../lib/useTaskDraft";
import { lastWorkspace } from "../lib/useSessionDraft";
import { useRetryOnReconnect } from "../lib/sessionSync";
import {
  WorkspacePicker, workspaceChoices, defaultWorkspace, onlyWorkspace,
  matchesSelection, workspaceIdentity, workspaceKey, type Project,
} from "../packages/workspace-picker";
import { api, ApiError, newOpKey, folderActions, watchNodes } from "../api";
import { StepSummary } from "./WorkflowStep";
import { templateLabel } from "./TemplateEditor";
import { RUNTIME_LABEL } from "../lib/task";
import type { Conversation, NodeInfo, NodeStatus, RuntimeName, Task, Template } from "../types";

type Attempt = { intent: string; key: string };
// Tab memory only. Do not mix message, personal or changed team contexts.
const teamDrafts = new Map<string, { text: string; attempt: Attempt | null; dispatch?: DispatchChoice }>();
const CUSTOM = "\u0000custom";

/**
 * Create a task. With `conv`: "交给 Agent" from a conversation (recent history
 * goes along as context). Without: a standalone "新建任务" from 任务.
 * Pick a named agent preset (one tap on a phone) or 自定义 node/workspace/runtime.
 */
export function HandoffModal({ newSession, requestedTool, personalID, initialInstruction, conv, onClose, onCreated, template, onRun }: {
  newSession?: boolean;
  requestedTool?: string | null;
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
  const [nodes, setNodes] = useState<NodeStatus[] | null>(null);
  const presetQuery = useQueryRecovery(newSession ? null : "agents", api.agents, 0, () => 0);
  // A late retry must not insert target cards above a workspace being touched.
  const [collapsed, setCollapsed] = useState(false);
  const presets = collapsed ? undefined : presetQuery.data;
  const goal = useRef<HTMLTextAreaElement>(null);
  const workspaceSelect = useRef<HTMLButtonElement>(null);
  const presetList = useRef<HTMLDivElement>(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(true);
  const reads = useRef(0);
  const initialChoice = useRef(true);
  const draftKey = template?.kind === "team" && !personalID && !conv && !initialInstruction
    ? JSON.stringify([template.id, template.agent, template.members]) : "";
  const draft = teamDrafts.get(draftKey);
  const first = useTaskDraft(newSession ? newDraftKey(requestedTool) : "");
  const [localText, setInstruction] = useState(initialInstruction || draft?.text || "");
  const instruction = newSession ? first.text : localText;
  const restored = first.fields;
  const confirmClear = useConfirmation();
  useLayoutEffect(() => {
    const box = goal.current;
    if (newSession && box?.value) box.setSelectionRange(box.value.length, box.value.length);
  }, [newSession]);
  const [choice, setChoice] = useState(newSession ? CUSTOM : ""); // preset name or CUSTOM
  const [model, setModel] = useState(restored.model || "");
  const [target, setTarget] = useState(restored.target || ""); // "node\u0000workspace"
  const [path, setPath] = useState(restored.path || "");
  const [worktree, setWorktree] = useState(restored.worktree || "");
  const [workspaceChanged, setWorkspaceChanged] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeName>((restored.runtime || requestedTool || "codex") as RuntimeName);
  const [ctxN, setCtxN] = useState(30);
  const [team, setTeam] = useState(false);
  const [dispatch, setDispatch] = useState<DispatchChoice | undefined>(draft?.dispatch);
  const savedTeam = selected?.kind === "team" ? selected : undefined;
  const isTeam = selected ? !!savedTeam : team;
  const { execute: autoStart, recipient: dispatchKey, fields: teamFields } =
    dispatchChoice(savedTeam ? savedTeam.agent ?? "" : choice === CUSTOM ? "" : choice, savedTeam, !!conv, dispatch);
  const [creating, setBusy] = useState(false);
  const [error, setErr] = useState("");
  const busy = newSession ? first.busy : creating;
  const err = newSession ? first.error : error;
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
    if (draftKey && instruction.trim()) teamDrafts.set(draftKey, { text: instruction, attempt: attempt.current, dispatch });
    else teamDrafts.delete(draftKey);
    onClose();
  }
  function discard() {
    teamDrafts.delete(draftKey);
    onClose();
  }

  async function loadNodes(background = false) {
    const read = ++reads.current;
    if (!background) {
      setLoadErr("");
      setLoading(true);
    }
    try {
      const value = await api.nodes();
      if (read !== reads.current) return;
      setNodes(value);
      setLoadErr("");
      setLoading(false);
    } catch (e) {
      if (read !== reads.current) return;
      setNodes(current => current ?? []);
      setLoading(false);
      setLoadErr(e instanceof ApiError && e.status === 503 ? tr("工作台尚未启用 Agent，请在执行电脑检查本机节点。") : (e as Error).message);
    }
  }
  useEffect(() => watchNodes(() => loadNodes(true)), []);
  useRetryOnReconnect(!!loadErr, loadNodes);
  useEffect(() => {
    loadNodes();
    if (!newSession && (!template || template.kind === "workflow")) {
      api.templates().then((items) => setSaved(personalID ? items.filter(item => item.kind === "team") : template ? [template, ...items.filter((item) => item.kind === "team")] : items)).catch(() => {});
    }
  }, [template, personalID, newSession]);

  useEffect(() => {
    // The draft stays mounted during a visit to the tool settings.
    const updated = (event: Event) => {
      const detail = (event as CustomEvent<NodeInfo | NodeStatus>).detail;
      if (!nodes?.some(item => item.name === detail.name)) { loadNodes(); return; }
      ++reads.current;
      setLoading(false);
      setLoadErr("");
      setNodes(current => current?.map(item => item.name !== detail.name ? item :
        "online" in detail ? detail : { ...item, info: detail }) ?? null);
    };
    window.addEventListener("lifeagent:tools", updated);
    window.addEventListener("lifeagent:workspaces", updated);
    return () => {
      window.removeEventListener("lifeagent:tools", updated);
      window.removeEventListener("lifeagent:workspaces", updated);
    };
  }, [nodes]);

  // Only a successful list may supply a default. Keep an explicit fallback on retry.
  useEffect(() => {
    if (choice || !presets) return;
    setChoice(presets.find((p) => p.available)?.name ?? CUSTOM);
  }, [presets, choice]);

  const options = useMemo(() => workspaceChoices(nodes ?? []), [nodes]);
  function selectWorkspace(node: string, ws: Project) {
    if (newSession) lastWorkspace.save(node, ws);
    setWorkspaceChanged(false);
    applyWorkspace(node, ws);
  }
  function applyWorkspace(node: string, ws: Project) {
    setTarget(workspaceKey(node, ws.name));
    setPath(ws.path);
    setWorktree(String(!!ws.worktree));
    setModel("");
    setSetting(undefined);
  }
  useEffect(() => {
    if (!nodes || loading || loadErr || target || !initialChoice.current) return;
    const last = newSession ? lastWorkspace.read() : null;
    const preferred = newSession ? defaultWorkspace(options, last, ({ node, ws }) =>
      !!node.info?.runtimes?.some(r => !r.error && (!requestedTool || r.name === requestedTool) && inProject(r, ws.name)))
      : onlyWorkspace(nodes);
    // A new page can open before the first computer has finished connecting.
    if (newSession && !preferred) return;
    initialChoice.current = false;
    if (!preferred) return;
    setWorkspaceChanged(!!last && workspaceIdentity(preferred.node.name, preferred.ws) !== last);
    applyWorkspace(preferred.node.name, preferred.ws);
    const available = preferred.node.info?.runtimes?.filter(r => !r.error && inProject(r, preferred.ws.name)) ?? [];
    const initial = available.find(item => item.name === "codex") ?? available[0];
    setRuntime((requestedTool || initial?.name || "codex") as RuntimeName);
  }, [nodes, options, loading, loadErr, target, requestedTool, newSession]);
  const chosen = options.find(o => o.key === target);
  const missingTarget = !!target && !matchesSelection(chosen, path, worktree);
  const runnable = !missingTarget && !chosen?.pending && !loadErr && !loading &&
    !!chosen?.node.info?.runtimes?.some(item => item.name === runtime && !item.error && inProject(item, chosen.ws.name));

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
  const scope = JSON.stringify([choice, target, effRuntime, model, selected?.id]);
  const [setting, setSetting] = useState<{ scope: string; level: string } | undefined>(() =>
    restored.effort ? { scope, level: restored.effort } : undefined);
  const effort = setting?.scope === scope ? setting.level : "";
  const fields = { target, path, ...(worktree && {worktree}), runtime, model, effort };
  // Keep an explicit selection with its text, including changes made after typing.
  useLayoutEffect(() => {
    if (newSession && instruction && !busy && Object.entries(fields).some(([k, v]) => restored[k] !== v)) {
      first.edit(instruction, fields);
    }
  }, [newSession, instruction, busy, target, path, worktree, runtime, model, effort]);
  const { catalog, enabled, retry } = useSessionCatalog(
    selected ? undefined : custom ? runnable ? chosen?.node.name : undefined : preset?.node,
    custom ? chosen?.ws.name : preset?.workspace, effRuntime);
  // The handoff dialog stays modal while the underlying page changes.
  // Only the full new-session page can suspend its draft and visit Settings.
  const picker = enabled && <EffortPicker settingsHref={newSession ? reasoningSettings : undefined} key={scope} catalog={catalog} model={custom ? model : preset?.model}
    disabled={busy} value={effort} onChange={level => setSetting({ scope, level })} retry={retry}/>;
  const wrongSource = selected?.single_conversation && !selected.usage?.closed && selected.bound_conversation_id && conv && conv.id !== selected.bound_conversation_id;
  const nativeNotice = effRuntime === "t3" ? tr("T3 Code 会登记项目并沿用原有权限。新建会话可填写模型 ID。停止等待后，任务可能仍在 T3 运行。") :
    effRuntime === "traecli" ? tr("沿用执行电脑上 TRAE CLI 的权限。如未登录，先在电脑终端运行 traecli login。") : "";
  const verifying = enabled && effRuntime === "traecli" && (!catalog || !!catalog.verification_required);
  const ready = selected ? !wrongSource : !verifying && (custom ? runnable : !!preset?.available);

  // Background preset/node loading can change hidden controls during a retry.
  // Only the submitted payload identifies the operation.
  function keyFor(payload: object) {
    const intent = JSON.stringify(payload);
    if (attempt.current?.intent !== intent) attempt.current = { intent, key: newOpKey() };
    return attempt.current.key;
  }

  const submit = async () => {
    if (!ready || (!flow && !instruction.trim()) || busy || submitting.current) return;
    const destination = custom && chosen ? { node: chosen.node.name, workspace: chosen.ws.name,
      workspace_target: { path: chosen.ws.path, worktree: !!chosen.ws.worktree },
      runtime, ...(model ? { model } : {}) } : undefined;
    if (newSession) {
      if (!destination || !chosen) return;
      const beforeSend = lastWorkspace.read();
      return first.send(key => api.createTask({
        ...destination, instruction: instruction.trim(), ...(effort ? { effort } : {}),
      }, key), task => {
        // A late receipt must not overwrite a newer choice in another tab.
        if (lastWorkspace.read() === beforeSend) lastWorkspace.save(chosen.node.name, chosen.ws);
        if (goal.current?.isConnected) onCreated(task);
      });
    }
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
        ...(!selected && effort ? { effort } : {}),
        instruction: instruction.trim(),
        ...(conv ? { conversation_id: conv.id, context_messages: ctxN } : {}),
        ...(isTeam ? teamFields : {}),
      };
      const body = selected
        ? { ...base, ...(savedTeam ? {} : { resident_id: selected.id }) }
        : destination
        ? { ...base, ...destination }
        : { ...base, agent: preset!.name };
      const t = await api.createTask(body, keyFor(body));
      teamDrafts.delete(draftKey);
      onCreated(t);
    } catch (e) {
      // Server answered → that key is spent; network error → keep it for a safe retry.
      if (e instanceof ApiError && e.status !== 409) attempt.current = null;
      setErr(e instanceof ApiError && e.status === 409 ? tr("任务正在创建中，请稍候") : (e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const noNode = nodes !== null && options.length === 0;
  const notice = workspaceNotice(chosen ? [chosen.node] : nodes ?? []);
  const needsWorkspace = !noNode && !target && nodes && !loadErr;
  const selectedError = chosen?.node.info?.runtimes?.find(item => item.name === runtime && inProject(item, chosen.ws.name))?.error;
  const title = template ? template.name : conv ? tr("交给 Agent") : tr("新建任务");
  const showNode = chosen && (chosen.node.name !== "local" || (nodes?.length ?? 0) > 1);
  const recipient = selected?.name || (custom ? [showNode ? chosen.node.name : "", RUNTIME_LABEL[runtime], chosen?.ws.name, model].filter(Boolean).join(" · ")
    : preset?.title || preset?.name);
  const display = (id?: string) => presetQuery.data?.find(p => p.name === id)?.title || id;
  const targetFields = <>
    <WorkspacePicker Menu={ChoiceMenu} Dialog={ActionDialog} nodes={nodes ?? []} options={options} selected={chosen} missing={missingTarget} error={loadErr}
      unconfirmed={!!newSession && !!first.retryKey} loading={loading} busy={busy} buttonRef={workspaceSelect}
      actions={folderActions} onSelect={selectWorkspace} onRefresh={() => loadNodes()}/>
    {chosen && !chosen.pending && !missingTarget && <RuntimeTools key={target} target={toolTarget(chosen.node, chosen.ws.name)}
      value={runtime} disabled={busy || loading || !!loadErr} onSelect={next => { setModel(""); setSetting(undefined); setRuntime(next as RuntimeName); }}
      onUpdate={retry}/>}
  </>;
  const modelFields = <>
    {custom && !selected && effRuntime !== "traecli" && ready &&
      <ModelPicker disabled={busy} key={target + runtime} catalog={catalog} value={model} onChange={setModel}/>}
    {verifying ? <small role="status">{catalog?.warning || tr("正在核对 TRAE CLI 登录状态…")}
      <button type="button" className="btn btn-quiet" onClick={retry}>{tr("重新检测")}</button></small> : picker}
  </>;
  if (newSession) return (
    <section className="new-session" aria-label={tr("新建会话")} aria-busy={busy}>
      <header><button className="btn btn-quiet" onClick={onClose} aria-label={tr("返回")}><ArrowLeft size={20}/></button>{tr("新会话")}
        {instruction && <button className="btn btn-quiet clear-draft" disabled={busy} onClick={confirmClear.show} title={tr("清空草稿")} aria-label={tr("清空草稿")}><Eraser size={17}/><span>{tr("清空草稿")}</span></button>}<DeskActions/></header>
      {confirmClear.open && <ActionDialog className="draft-confirm" title={tr("清空草稿")} busy={busy} onDismiss={confirmClear.close}>
        <h3>{tr("清空这条未发送的消息？")}</h3>
        <footer>
          <button data-initial-focus className="btn btn-quiet" onClick={confirmClear.close}>{tr("取消")}</button>
          <button className="btn btn-danger" onClick={() => {
            first.edit(""); confirmClear.close(); goal.current?.focus();
          }}>{tr("清空")}</button>
        </footer>
      </ActionDialog>}
      <div className="desk-intro">
        <Hedgehog mood="idle" size={64}/>
        <h1>{instruction ? tr("继续写草稿") : tr("想从哪里开始？")}</h1>
        <p>{tr("发送第一条消息后创建会话")}</p>
      </div>
      <div className="first-message">
        {workspaceChanged && ready && <div role="status" className="workspace-notice">
          {tr("上次的工作区不可用，请核对当前工作区。")}
        </div>}
        {nodes && !loading && !ready && !verifying && !needsWorkspace && <div role="status" className="workspace-notice">
          {loadErr || (missingTarget ? tr("原工作区离线或位置已更改。请刷新列表或重新选择工作区。")
            : chosen?.pending ? tr("工作区已保存。任务、待发和审批结束后，请完整重启电脑工作台，再刷新列表。")
            : selectedError || (chosen && !chosen.node.info?.runtimes?.some(r => !r.error && inProject(r, chosen.ws.name))
              ? runtimeRows(toolTarget(chosen.node, chosen.ws.name)).some(row => row.selectable)
                ? tr("选择运行工具即可在当前项目启用，发送后才会开始会话。")
                : tr("工作区已连接。打开「管理工具」查看检测结果或启用工具。") : tr(notice.hint)))}
          {(loadErr || missingTarget || chosen?.pending || noNode) &&
            <button type="button" className="btn btn-quiet" onClick={() => loadNodes()}>{loadErr ? tr("重试") : tr("刷新列表")}</button>}
          <a className="btn btn-quiet" href="#/settings?setup=agent">{tr("AI 工具与项目")}</a>
        </div>}
        {err && <div role="alert" className="composer-err">{err}</div>}
        {nativeNotice && chosen && <p role="status">{nativeNotice}</p>}
        <textarea ref={goal} autoFocus aria-label={tr("第一条消息")} placeholder={tr("输入消息…")} readOnly={busy}
          rows={2} value={instruction} onChange={e => first.edit(e.target.value, fields)}
          onKeyDown={e => sendOnEnter(e, submit)} title={tr("Enter 发送，Shift+Enter 换行")} />
        <div className="first-tools">
          <div className="session-choices">{targetFields}{modelFields}</div>
          <button ref={submitButton} className="btn btn-primary" aria-label={busy ? tr("发送中") : tr("发送")}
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
          <button className="handoff-x" disabled={busy} onClick={dismiss} aria-label={tr("关闭")} title={draftKey ? tr("关闭并在此页保留草稿") : tr("关闭")}><X size={16} /></button>
        </div>
        <div className="handoff-body">
          {personalID && <small className="muted">{tr("确认后创建关联任务。只发送下方指令，待办由你手动完成。")}</small>}
          <textarea ref={goal} data-initial-focus aria-label={tr("任务目标")} readOnly={busy} rows={4} value={instruction} onChange={(e) => setInstruction(e.target.value)}
            placeholder={selected?.kind === "team" ? tr("希望团队完成什么？写下目标和验收要求…") : flow ? tr("本次运行的目标或补充信息（可选）") : conv ? tr("帮我排查这个告警 / 按群里的需求改代码并起草回复") : tr("要 Agent 做什么？例如：给 README 补一段快速开始")}
            title={flow ? undefined : tr("Enter 提交，Shift+Enter 换行")}
            onKeyDown={e => { if (!flow || e.metaKey || e.ctrlKey) sendOnEnter(e, submit); }} />

          {!template && saved.length > 0 && <label className="template-field">{tr("派给")}
            <select disabled={busy} value={selectedID} onChange={(e) => {
              setSelectedID(e.target.value);
            }}>
              <option value="">{tr("临时任务")}</option>
              {saved.map((s) => <option key={s.id} value={s.id}>{templateLabel[s.kind]} · {s.name}</option>)}
            </select>
          </label>}
          {selected && <div className="saved-target">
            {selected.kind === "team" ? <div className="handoff-team">
              <span>{tr("主持")}　{display(selected.agent)}</span>
              <span>{tr("执行")}　{selected.members?.map(display).join("、")}</span>
            </div>
              : selected.kind === "resident" ? <>{tr("常驻 Agent · {0}。", display(selected.agent))}
                {wrongSource ? <span className="composer-err">{tr("已绑定其他会话，请选择另一个 Agent 或先重置会话。")}</span>
                  : selected.single_conversation ? tr("只允许绑定一个聊天来源，个人派活和定时任务共享此上下文。")
                  : tr("各次派活共享上下文，跨渠道派活前请确认信息可以共享。")}</>
              : <ol className="library-steps">{selected.steps?.map((s, i) => <li key={i}><StepSummary step={s} teams={saved} /></li>)}</ol>}
          </div>}
          {!selected && !presets && (
            <div>
              <span role="status">{presetQuery.slow ? tr("读取预设时间较长，可重试或改用自定义") : presetQuery.busy ? tr("正在读取 Agent 预设…") :
                presetQuery.data ? (presetQuery.data.length ? tr("预设已恢复，仍用自定义") : tr("暂无预设，仍用自定义")) :
                tr("预设读取失败（第 {0} 次）{1}", presetQuery.failures, custom ? tr("，仍用自定义") : "")}</span>
              {(presetQuery.error || presetQuery.slow || collapsed) && <div>
                {presetQuery.data ? <button type="button" className="btn btn-ghost" disabled={busy || !presetQuery.data.length}
                  onClick={() => setCollapsed(false)}>{tr("展开预设")}</button> :
                <button type="button" className="btn btn-ghost" disabled={busy}
                  aria-disabled={presetQuery.busy && !presetQuery.slow} onClick={() => void presetQuery.retry()}>
                  {presetQuery.busy && !presetQuery.slow ? tr("重试中…") : tr("重试预设")}
                </button>}
                {!custom && <button type="button" className="btn btn-quiet" disabled={busy || noNode}
                  onClick={() => { setCollapsed(true); setChoice(CUSTOM); }}>{tr("改用自定义")}</button>}
              </div>}
            </div>
          )}
          {!selected && presets && presets.length > 1 && (
            <div className="team-toggle">
              <label className="team-switch">
                <input type="checkbox" disabled={busy} checked={team} onChange={(e) => {
                  setTeam(e.target.checked);
                  // Keep the initial selection with its lead. Leaving this
                  // context discards the prior direct-dispatch choice.
                  if (!e.target.checked) setDispatch({ recipient: "", execute: false });
                  else if (!dispatch && choice && choice !== CUSTOM) setDispatch({ recipient: dispatchKey, execute: autoStart });
                }} />
                <Users size={14} /> <span>{tr("团队模式")}</span>
                <span className="muted">{tr("主 Agent 先拆解，再分派给多台机器上的 Agent 并行做")}</span>
              </label>
            </div>
          )}

          {!selected && presets && presets.length > 0 && team && <div className="preset-caption">{tr("谁来当主 Agent（在它的机器上调研、拆解）")}</div>}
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
                  <span className="preset-title">{tr("自定义")}</span>
                  <span className="preset-meta">{tr("自选节点、工作区和运行时")}</span>
                </button>
              )}
            </div>
          )}

          {isTeam && (
            <label className="team-switch">
              <input type="checkbox" disabled={busy || (!savedTeam && !preset?.available)} checked={!autoStart}
                onChange={e => setDispatch({ recipient: dispatchKey, execute: !e.target.checked })} />
              <span>{tr("先看计划，等我确认后再分派")}</span>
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
                  <span>{tr("带上最近消息")}</span>
                  <input type="number" disabled={busy} min={1} max={200} value={ctxN} onChange={(e) => setCtxN(Math.max(1, Math.min(200, Number(e.target.value) || 0)))} />
                </label>
              )}
            </div>
          )}
          {!selected && <div className="session-choices">{modelFields}</div>}
          <p className="handoff-hint">
            {isTeam && <>
              <span role="status">{autoStart ? tr("计划通过检查后，成员将直接执行。") : tr("生成计划后会等你确认。")}</span>
              {tr("成员沿用各自工具的权限，结束后由主 Agent 汇总。")}
            </>}
            {isTeam ? "" : selected ? tr("各工具沿用执行电脑上的权限设置。") : nativeNotice || (team ? "" : effRuntime === "agy"
              ? tr("沿用执行电脑上 Antigravity CLI 的权限，普通任务不转发逐步审批。")
              : tr("沿用执行电脑上工具的权限设置，可能访问项目外的文件。需要你确认的操作会显示审批卡片。"))}
            {conv ? flow ? " " + tr("最近 30 条消息会发给第一步的模型，后续步骤会收到上一步结果。") : " " + tr("会话内容会作为上下文发给模型。") : ""}
          </p>
          {custom && !selected && chosen?.pending && <p role="status">{tr("工作区已保存。任务、待发和审批结束后，请完整重启电脑工作台，再刷新列表。")}</p>}
          {loadErr && <div role="status" className="composer-err handoff-err">{loadErr}</div>}
          {err && <div role="alert" className="composer-err handoff-err">{err}</div>}
        </div>
        <div className="handoff-foot">
          <button className="btn btn-quiet" disabled={busy} onClick={discard}>{draftKey && instruction.trim() ? tr("放弃草稿") : tr("取消")}</button>
          {busy && <span className="handoff-progress" role="status">
            <LoaderCircle size={16} aria-hidden="true" />
            <span title={recipient}>{recipient}</span>
          </span>}
          <button ref={submitButton} className="btn btn-primary" disabled={!ready || (!flow && !instruction.trim())}
            aria-disabled={busy || undefined} onClick={submit}
            title={!ready ? (custom ? (loadErr || selectedError || tr(notice.hint)) : preset?.reason ?? tr("选择一个 Agent")) : flow ? queueKey : tr("Enter 提交，Shift+Enter 换行")}>
            {busy ? tr("创建中…") : flow ? tr("运行工作流") : isTeam ? (autoStart ? tr("生成计划并执行") : tr("只生成计划")) : selected ? tr("派活") : conv ? tr("交给 Agent") : tr("创建")}
          </button>
        </div>
    </ActionDialog>
  );
}
