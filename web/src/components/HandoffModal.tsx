import { sendOnEnter } from "../packages/composer";
import {
  checkTemplateAvailability,
  createHandoffStore,
  evaluatePersonalDraftGuard,
  type HandoffDraft,
  type PersonalContextSnapshot,
} from "../packages/composer/handoffSession";
import { ActionDialog, useQueryRecovery } from "../packages/controls";
import "./new-session.css";
import { ArrowLeft, ArrowUp, SlidersHorizontal, Bot, LoaderCircle, Plus, Users, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ModelPicker, type ModelCatalog } from "../packages/model-picker";
import { api, ApiError, isMock, newOpKey, req } from "../api";
import { StepSummary } from "./WorkflowStep";
import { templateLabel } from "./TemplateEditor";
import { RUNTIME_LABEL } from "../lib/task";
import type { Conversation, NodeStatus, RuntimeName, Task, Template } from "../types";

// Tab memory only. Scoped per entry context; never mix message, personal or changed team contexts.
const handoffStore = createHandoffStore();
const CUSTOM = "\u0000custom";
const EMPTY_TEMPLATES: Template[] = [];

/**
 * Create a task. With `conv`: "交给 Agent" from a conversation (recent history
 * goes along as context). Without: a standalone "新建任务" from 任务.
 * Pick a named agent preset (one tap on a phone) or 自定义 node/workspace/runtime.
 */
export function HandoffModal({
  newSession,
  personalID,
  personal,
  initialInstruction,
  conv,
  onClose,
  onCreated,
  onOpenCreated,
  onRefreshWork,
  template,
  onRun,
}: {
  newSession?: boolean;
  personalID?: string;
  personal?: PersonalContextSnapshot;
  initialInstruction?: string;
  template?: Template;
  onRun: (id: string) => void;
  conv?: Conversation;
  onClose: () => void;
  onCreated: (t: Task) => void;
  onOpenCreated?: (id: string) => void;
  onRefreshWork?: () => void;
}) {
  const contextKey = newSession
    ? "new"
    : personalID
    ? `personal:${personalID}`
    : conv
    ? `conv:${conv.id}`
    : template
    ? JSON.stringify(["template", template.id, template.agent, template.members])
    : "standalone";
  const slot = useMemo(() => handoffStore(contextKey), [contextKey]);
  const slotState = useSyncExternalStore(slot.subscribe, slot.snapshot, slot.snapshot);

  const initialSnapshot = useRef(slot.snapshot()).current;
  const restored = newSession
    ? initialSnapshot.pending?.draft ?? null
    : initialSnapshot.pending?.draft ?? initialSnapshot.draft;
  const [reopened] = useState(
    () => !newSession && Boolean(initialSnapshot.draft || initialSnapshot.attempt || initialSnapshot.pending),
  );
  const [resumeOffer, setResumeOffer] = useState(
    () => Boolean(newSession && !initialSnapshot.pending && initialSnapshot.draft?.instruction.trim()),
  );

  const needTemplates = !newSession && (!template || template.kind === "workflow");
  const loadTemplates = useCallback(async () => {
    const items = await api.templates();
    return personalID
      ? items.filter((item) => item.kind === "team")
      : template
      ? [template, ...items.filter((item) => item.kind === "team")]
      : items;
  }, [personalID, template]);
  const templateQuery = useQueryRecovery(
    needTemplates ? JSON.stringify(["templates", personalID ?? "", template?.id ?? ""]) : null,
    loadTemplates,
    0,
    () => 0,
  );
  const saved = useMemo(
    () => templateQuery.data ?? (template ? [template] : EMPTY_TEMPLATES),
    [templateQuery.data, template],
  );

  const [selectedID, setSelectedID] = useState(restored?.selectedID ?? template?.id ?? "");
  const selected = saved.find((s) => s.id === selectedID);
  const flow = selected?.kind === "workflow";
  const [nodes, setNodes] = useState<NodeStatus[] | null>(null);
  const presetQuery = useQueryRecovery(newSession ? null : "agents", api.agents, 0, () => 0);
  // A late retry must not insert target cards above a workspace being touched.
  const [collapsed, setCollapsed] = useState(false);
  const presets = collapsed ? undefined : presetQuery.data;
  const goal = useRef<HTMLTextAreaElement>(null);
  const workspaceSelect = useRef<HTMLSelectElement>(null);
  const presetList = useRef<HTMLDivElement>(null);
  const [loadErr, setLoadErr] = useState("");
  const [instruction, setInstruction] = useState(
    restored?.instruction ?? (newSession ? "" : initialInstruction || ""),
  );
  const [choice, setChoice] = useState(restored?.choice ?? (newSession ? CUSTOM : ""));
  const [model, setModel] = useState(restored?.model ?? "");
  const [target, setTarget] = useState(restored?.target ?? ""); // "node\u0000workspace"
  const [runtime, setRuntime] = useState<RuntimeName>((restored?.runtime as RuntimeName) || "codex");
  const [ctxN, setCtxN] = useState(restored?.ctxN ?? 30);
  const [team, setTeam] = useState(Boolean(restored?.team));
  // Comparing leads or reopening a draft must never transfer or persist auto-start.
  const [autoStartLead, setAutoStartLead] = useState<string | null>(null);
  const autoStart = team && !selected && autoStartLead === choice;
  const [confirmedGuard, setConfirmedGuard] = useState(false);
  const [syncedTitle, setSyncedTitle] = useState(false);

  const busy = Boolean(slotState.pending);
  const err = slotState.error;
  const submitButton = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const discarded = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const active = document.activeElement;
    const button = submitButton.current;
    if ((busy || err) && (!active || active === document.body || active === button?.closest("dialog"))) {
      button?.focus();
    }
  }, [busy, err]);

  const personalCurrent = useMemo<PersonalContextSnapshot | undefined>(() => {
    if (!personalID) return undefined;
    if (personal) return personal;
    if (initialInstruction !== undefined) {
      return { title: initialInstruction, done: false, taskCount: 0 };
    }
    return undefined;
  }, [personalID, personal, initialInstruction]);

  const guardDraft = useMemo<HandoffDraft | null>(() => {
    if (!initialSnapshot.draft) return null;
    if (!syncedTitle || !personalCurrent) return initialSnapshot.draft;
    return { ...initialSnapshot.draft, sourceTitle: personalCurrent.title };
  }, [initialSnapshot.draft, syncedTitle, personalCurrent]);

  const personalGuard = useMemo(
    () =>
      personalID
        ? evaluatePersonalDraftGuard(guardDraft, slotState.attempt, personalCurrent, reopened)
        : null,
    [personalID, guardDraft, slotState.attempt, personalCurrent, reopened],
  );
  const guardBlocked = Boolean(personalGuard?.needsConfirm && !confirmedGuard);

  const buildDraft = useCallback((): HandoffDraft => ({
    instruction,
    selectedID,
    choice,
    model,
    target,
    runtime,
    ctxN,
    team,
    ...(personalCurrent
      ? {
          sourceTitle: personalCurrent.title,
          sourceTaskCount: personalCurrent.taskCount,
          sourceDone: personalCurrent.done,
        }
      : {}),
  }), [instruction, selectedID, choice, model, target, runtime, ctxN, team, personalCurrent]);

  const hasLocalChanges = newSession
    ? Boolean(instruction.trim())
    : Boolean(
        (template?.kind === "team" && instruction.trim()) ||
          (instruction.trim() && instruction !== (initialInstruction || "")) ||
          selectedID !== (template?.id || "") ||
          team ||
          Boolean(model) ||
          (Boolean(conv) && ctxN !== 30),
      );
  const hasRestorableDraft = Boolean(slotState.draft || slotState.attempt || hasLocalChanges);

  const latestDraftRef = useRef<HandoffDraft>(buildDraft());
  const latestShouldSaveNew = useRef(false);
  latestDraftRef.current = buildDraft();
  latestShouldSaveNew.current = Boolean(newSession && !resumeOffer && (instruction.trim() || slotState.attempt));

  useEffect(() => {
    if (!newSession) return;
    return () => {
      if (!discarded.current && !slot.snapshot().pending && latestShouldSaveNew.current) {
        slot.saveDraft(latestDraftRef.current);
      }
    };
  }, [newSession, slot]);

  function dismiss() {
    if (slot.snapshot().pending) return;
    if (newSession) {
      if (!resumeOffer && (instruction.trim() || slotState.attempt)) {
        slot.saveDraft(buildDraft());
      }
    } else if (hasLocalChanges || slotState.attempt) {
      slot.saveDraft(buildDraft());
    } else {
      slot.discard();
    }
    onClose();
  }

  function discard() {
    if (slot.snapshot().pending) return;
    discarded.current = true;
    slot.discard();
    onClose();
  }

  function loadNodes() {
    setLoadErr("");
    setNodes(null);
    const fail = (e: unknown) =>
      setLoadErr(
        e instanceof ApiError && e.status === 503
          ? "未启用 Agent 协同（config.yaml 里配置 node）"
          : (e as Error).message,
      );
    api.nodes().then(setNodes).catch((e) => { setNodes([]); fail(e); });
  }
  useEffect(() => {
    loadNodes();
  }, [template, personalID, newSession]);

  // Only a successful list may supply a default. Keep an explicit fallback on retry.
  useEffect(() => {
    if (choice || !presets) return;
    setChoice(presets.find((p) => p.available)?.name ?? CUSTOM);
  }, [presets, choice]);

  const options = useMemo(
    () =>
      (nodes ?? [])
        .filter((n) => n.online && n.info)
        .flatMap((n) => n.info!.workspaces.map((w) => ({ key: `${n.name}\u0000${w.name}`, node: n, ws: w }))),
    [nodes],
  );
  useEffect(() => {
    if (!target && options.length) setTarget(options[0].key);
  }, [options, target]);
  const chosen = options.find((o) => o.key === target);
  const loadModels = useCallback(
    (signal: AbortSignal) => {
      if (isMock() || !chosen) return Promise.resolve<ModelCatalog>({});
      const query = new URLSearchParams({ node: chosen.node.name, workspace: chosen.ws.name, runtime });
      return req<ModelCatalog>("/api/session/models?" + query, { signal });
    },
    [chosen, runtime],
  );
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
  const wrongSource =
    selected?.single_conversation &&
    !selected.usage?.closed &&
    selected.bound_conversation_id &&
    conv &&
    conv.id !== selected.bound_conversation_id;

  const templateAvail = useMemo(
    () => checkTemplateAvailability(selected, presetQuery.data, presetQuery.error),
    [selected, presetQuery.data, presetQuery.error],
  );
  const presetWaiting = presetQuery.busy && !presetQuery.slow;
  const templateWaiting = templateQuery.busy && !templateQuery.slow;
  const showTemplateStatus = Boolean(
    needTemplates && (templateQuery.error || templateQuery.slow || (templateQuery.retrying && templateQuery.busy)),
  );

  const ready = selected
    ? !wrongSource && !templateAvail.blocked
    : custom
    ? !!chosen && runtimes.some((r) => r.name === runtime)
    : !!preset?.available;
  const canSubmit = ready && !guardBlocked;

  const noNode = nodes !== null && options.length === 0;
  const title = template ? template.name : conv ? "交给 Agent" : "新建任务";
  const recipient =
    slotState.pending?.recipient ||
    selected?.name ||
    (custom
      ? [RUNTIME_LABEL[runtime], chosen?.ws.name, model].filter(Boolean).join(" · ")
      : preset?.title || preset?.name);
  const display = (id?: string) => presetQuery.data?.find((p) => p.name === id)?.title || id;

  const submit = async () => {
    if (!canSubmit || (!flow && !instruction.trim()) || busy) return;
    const trimmed = instruction.trim();
    const payload = flow
      ? { workflow: selected!.id, instruction: trimmed, conversation: conv?.id }
      : (() => {
          const base = {
            personal_id: personalID,
            instruction: trimmed,
            ...(conv ? { conversation_id: conv.id, context_messages: ctxN } : {}),
            ...(!selected && team ? { team: true, auto_start: autoStart } : {}),
          };
          return selected
            ? { ...base, ...(selected.kind === "team" ? { team_id: selected.id } : { resident_id: selected.id }) }
            : custom
            ? { ...base, node: chosen!.node.name, workspace: chosen!.ws.name, runtime, ...(model ? { model } : {}) }
            : { ...base, agent: preset!.name };
        })();

    const intent = JSON.stringify(payload);
    const ticket = slot.begin(intent, newOpKey, recipient || title, buildDraft());
    if (!ticket) return;

    try {
      if (flow) {
        const run = await api.startWorkflow(selected!.id, trimmed, ticket.key, conv?.id);
        onRefreshWork?.();
        const detached = !mounted.current;
        ticket.finish({ kind: "ok", detached, created: { id: run.id, title: selected!.name, kind: "workflow" } });
        if (!detached) {
          discarded.current = true;
          onRun(run.id);
        }
        return;
      }
      const t = await api.createTask(payload as Parameters<typeof api.createTask>[0], ticket.key);
      onRefreshWork?.();
      const detached = !mounted.current || (newSession && !goal.current?.isConnected);
      ticket.finish({
        kind: "ok",
        detached,
        created: { id: t.id, title: t.title || trimmed.slice(0, 28), kind: "task" },
      });
      if (!detached) {
        discarded.current = true;
        onCreated(t);
      }
    } catch (e) {
      // Server answered with non-409 -> key is spent; network error or 409 -> keep key for safe retry.
      if (e instanceof ApiError && e.status !== 409) {
        ticket.finish({ kind: "rejected", message: e.message });
      } else {
        ticket.finish({
          kind: "uncertain",
          message: e instanceof ApiError && e.status === 409 ? "任务正在创建中，请稍候" : (e as Error).message,
        });
      }
    }
  };

  const restoreNewDraft = () => {
    const savedDraft = slot.snapshot().draft;
    if (!savedDraft) return;
    setInstruction(savedDraft.instruction);
    if (savedDraft.target) setTarget(savedDraft.target);
    if (savedDraft.runtime) setRuntime(savedDraft.runtime as RuntimeName);
    setModel(savedDraft.model ?? "");
    setResumeOffer(false);
    requestAnimationFrame(() => goal.current?.focus());
  };

  const startBlankNew = () => {
    slot.discard();
    setInstruction("");
    setModel("");
    setResumeOffer(false);
    requestAnimationFrame(() => goal.current?.focus());
  };

  const targetFields = (
    <>
      <label>
        <span>节点 / 工作区</span>
        <select
          ref={workspaceSelect}
          value={target}
          onChange={(e) => { setModel(""); setTarget(e.target.value); }}
          disabled={busy || noNode}
        >
          {noNode && <option>没有在线节点</option>}
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.node.name} / {o.ws.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>运行工具</span>
        <select
          value={runtime}
          onChange={(e) => { setModel(""); setRuntime(e.target.value as RuntimeName); }}
          disabled={busy || !runtimes.length}
        >
          {!runtimes.length && <option>暂无可用工具</option>}
          {runtimes.map((r) => (
            <option key={r.name} value={r.name}>
              {RUNTIME_LABEL[r.name] ?? r.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );

  if (newSession) {
    const pendingDraftPreview = slotState.draft?.instruction.trim() ?? "";
    const hasUncertainNew = Boolean(slotState.attempt?.uncertain);
    return (
      <section className="new-session" aria-label="新建会话" aria-busy={busy}>
        <header>
          <button className="btn btn-quiet" disabled={busy} onClick={dismiss} aria-label="返回">
            <ArrowLeft size={18} />
          </button>
          新会话
        </header>
        <div className="first-message">
          {slotState.created && !busy && (
            <div role="status" className="handoff-banner">
              <span>上一条消息已创建会话「{slotState.created.title}」</span>
              <div className="handoff-banner-actions">
                {onOpenCreated && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      const id = slotState.created!.id;
                      slot.clearCreated();
                      onOpenCreated(id);
                    }}
                  >
                    查看会话
                  </button>
                )}
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => slot.clearCreated()}>
                  知道了
                </button>
              </div>
            </div>
          )}
          {resumeOffer && !busy && pendingDraftPreview && (
            <div role="status" className="handoff-banner">
              <span>
                有未发送的草稿「{pendingDraftPreview.slice(0, 32)}
                {pendingDraftPreview.length > 32 ? "…" : ""}」
                {hasUncertainNew ? "（上次发送未确认，继续草稿将沿用原请求号重试）" : ""}
              </span>
              <div className="handoff-banner-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={restoreNewDraft}>
                  继续草稿
                </button>
                <button type="button" className="btn btn-quiet btn-sm" onClick={startBlankNew}>
                  空白新建
                </button>
              </div>
            </div>
          )}
          {busy && (
            <div role="status" className="handoff-banner">
              <span>正在创建会话{recipient ? `（${recipient}）` : ""}，请稍候…</span>
            </div>
          )}
          {nodes && !ready && (
            <div role="status">
              {loadErr || (noNode ? "没有在线工作区" : "当前工作区暂无可用工具")}
              <button className="btn btn-quiet" disabled={busy} onClick={loadNodes}>
                重新连接
              </button>
            </div>
          )}
          {err && !resumeOffer && (
            <div role="alert" className="composer-err">
              {err}
            </div>
          )}
          <textarea
            ref={goal}
            autoFocus
            aria-label="第一条消息"
            placeholder="输入消息…"
            readOnly={busy}
            rows={2}
            value={instruction}
            onChange={(e) => {
              if (resumeOffer) {
                slot.clearError();
                setResumeOffer(false);
              }
              setInstruction(e.target.value);
            }}
            onKeyDown={(e) => sendOnEnter(e, submit)}
            title="Enter 发送，Shift+Enter 换行"
          />
          <div className="first-tools">
            <details>
              <summary title="会话设置">
                <SlidersHorizontal size={15} />
                <span>{recipient || "会话设置"}</span>
              </summary>
              <div className="handoff-grid no-ctx">
                {targetFields}
                {chosen && runtimes.some((r) => r.name === runtime) && (
                  <ModelPicker disabled={busy} key={target + runtime} load={loadModels} value={model} onChange={setModel} />
                )}
              </div>
            </details>
            <button
              ref={submitButton}
              className="btn btn-primary"
              aria-label={busy ? "发送中" : "发送"}
              disabled={!ready || !instruction.trim()}
              aria-disabled={busy || undefined}
              onClick={submit}
            >
              {busy ? <LoaderCircle size={18} /> : <ArrowUp size={19} />}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <ActionDialog className="handoff" title={title} busy={busy} onDismiss={dismiss}>
      <div className="handoff-head">
        {selected?.kind === "team" ? <Users size={19} /> : conv ? <Bot size={16} /> : <Plus size={16} />} <span>{title}</span>
        {conv && <span className="muted handoff-src">· {conv.title}</span>}
        <button
          className="handoff-x"
          disabled={busy}
          onClick={dismiss}
          aria-label="关闭"
          title={hasRestorableDraft ? "关闭并在此页保留草稿" : "关闭"}
        >
          <X size={16} />
        </button>
      </div>
      <div className="handoff-body">
        {personalID && <small className="muted">确认后创建关联任务。只发送下方指令，待办由你手动完成。</small>}
        {personalGuard?.needsConfirm && (
          <div role="status" className="handoff-guard">
            {personalGuard.reasons.map((reason, idx) => (
              <p key={idx}>{reason}</p>
            ))}
            <div className="handoff-guard-actions">
              {personalGuard.titleChanged && personalCurrent && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setInstruction(personalCurrent.title);
                    setSyncedTitle(true);
                    goal.current?.focus();
                  }}
                >
                  改用最新标题
                </button>
              )}
              <label className="team-switch">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={confirmedGuard}
                  onChange={(e) => setConfirmedGuard(e.target.checked)}
                />
                <span>我已核对最新待办状态，确认按当前草稿提交</span>
              </label>
            </div>
          </div>
        )}
        <textarea
          ref={goal}
          data-initial-focus
          aria-label="任务目标"
          readOnly={busy}
          rows={4}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={
            selected?.kind === "team"
              ? "希望团队完成什么？写下目标和验收要求…"
              : flow
              ? "本次运行的目标或补充信息（可选）"
              : conv
              ? "帮我排查这个告警 / 按群里的需求改代码并起草回复"
              : "要 Agent 做什么？例如：给 README 补一段快速开始"
          }
          title={flow ? undefined : "Enter 提交，Shift+Enter 换行"}
          onKeyDown={(e) => {
            if (!flow || e.metaKey || e.ctrlKey) sendOnEnter(e, submit);
          }}
        />

        {showTemplateStatus && (
          <div role="status" className="handoff-inline-status">
            <span>
              {templateWaiting
                ? "正在重新读取模板…"
                : templateQuery.slow
                ? "读取模板时间较长，仍可创建临时任务"
                : `模板读取失败（${templateQuery.error}），仍可创建临时任务`}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              aria-disabled={templateWaiting || undefined}
              onClick={() => {
                if (!templateWaiting) void templateQuery.retry();
              }}
            >
              {templateWaiting ? "重试中…" : templateQuery.slow ? "中止并重试" : "重试模板"}
            </button>
          </div>
        )}

        {!template && saved.length > 0 && (
          <label className="template-field">
            派给
            <select
              disabled={busy}
              value={selectedID}
              onChange={(e) => {
                setAutoStartLead(null);
                setSelectedID(e.target.value);
              }}
            >
              <option value="">临时任务</option>
              {saved.map((s) => (
                <option key={s.id} value={s.id}>
                  {templateLabel[s.kind]} · {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {selected && (
          <div className="saved-target">
            {selected.kind === "team" ? (
              <div className="handoff-team">
                <span>
                  主持　{display(selected.agent)}
                  {templateAvail.blocked ? "（离线）" : ""}
                </span>
                <span>
                  执行　
                  {selected.members
                    ?.map((id) => {
                      const offline = templateAvail.offlineMembers.some((m) => m.name === id);
                      return `${display(id)}${offline ? "（离线）" : ""}`;
                    })
                    .join("、")}
                </span>
                <strong>你确认计划后，成员才会开始执行。</strong>
              </div>
            ) : selected.kind === "resident" ? (
              <>
                {`常驻 Agent · ${display(selected.agent)}。`}
                {wrongSource ? (
                  <span className="composer-err">已绑定其他会话，请选择另一个 Agent 或先重置会话。</span>
                ) : selected.single_conversation ? (
                  "只允许绑定一个聊天来源，个人派活和定时任务共享此上下文。"
                ) : (
                  "各次派活共享上下文，跨渠道派活前请确认信息可以共享。"
                )}
              </>
            ) : (
              <ol className="library-steps">
                {selected.steps?.map((s, i) => (
                  <li key={i}>
                    <StepSummary step={s} teams={saved} />
                  </li>
                ))}
              </ol>
            )}
            {templateAvail.blocked && (
              <div role="status" className="handoff-inline-status is-offline">
                <span>{templateAvail.blockReason}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  aria-disabled={presetWaiting || undefined}
                  onClick={() => {
                    if (!presetWaiting) void presetQuery.retry();
                  }}
                >
                  {presetWaiting ? "检查中…" : "重新检查"}
                </button>
              </div>
            )}
            {!templateAvail.blocked && templateAvail.offlineMembers.length > 0 && (
              <div role="status" className="handoff-inline-status">
                <span>
                  部分执行成员离线（{templateAvail.offlineMembers.map((m) => m.title).join("、")}），仍可先生成计划。
                </span>
              </div>
            )}
          </div>
        )}
        {!selected && !presets && (
          <div>
            <span role="status">
              {presetQuery.slow
                ? "读取预设时间较长，可重试或改用自定义"
                : presetQuery.busy
                ? "正在读取 Agent 预设…"
                : presetQuery.data
                ? presetQuery.data.length
                  ? "预设已恢复，仍用自定义"
                  : "暂无预设，仍用自定义"
                : `预设读取失败（第 ${presetQuery.failures} 次）${custom ? "，仍用自定义" : ""}`}
            </span>
            {(presetQuery.error || presetQuery.slow || collapsed) && (
              <div>
                {presetQuery.data ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy || !presetQuery.data.length}
                    onClick={() => setCollapsed(false)}
                  >
                    展开预设
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy}
                    aria-disabled={presetQuery.busy && !presetQuery.slow}
                    onClick={() => void presetQuery.retry()}
                  >
                    {presetQuery.busy && !presetQuery.slow ? "重试中…" : "重试预设"}
                  </button>
                )}
                {!custom && (
                  <button
                    type="button"
                    className="btn btn-quiet"
                    disabled={busy || noNode}
                    onClick={() => {
                      setCollapsed(true);
                      setChoice(CUSTOM);
                    }}
                  >
                    改用自定义
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {!selected && presets && presets.length > 1 && (
          <div className="team-toggle">
            <label className="team-switch">
              <input
                type="checkbox"
                disabled={busy}
                checked={team}
                onChange={(e) => {
                  setTeam(e.target.checked);
                  if (!e.target.checked) setAutoStartLead(null);
                }}
              />
              <Users size={14} /> <span>团队模式</span>
              <span className="muted">主 Agent 先拆解，再分派给多台机器上的 Agent 并行做</span>
            </label>
          </div>
        )}

        {!selected && presets && presets.length > 0 && team && (
          <div className="preset-caption">谁来当主 Agent（在它的机器上调研、拆解）</div>
        )}
        {!selected && presets && presets.length > 0 && (
          <div ref={presetList} className="preset-list" role="radiogroup" aria-label="Agent">
            {presets.map((p) => (
              <button
                key={p.name}
                role="radio"
                aria-checked={choice === p.name}
                disabled={busy || !p.available}
                className={`preset${choice === p.name ? " is-on" : ""}`}
                onClick={() => setChoice(p.name)}
                title={p.available ? p.instructions || undefined : p.reason}
              >
                <span className="preset-title">{p.title || p.name}</span>
                <span className="preset-meta">
                  {p.available ? `${p.node} · ${p.workspace} · ${RUNTIME_LABEL[p.runtime] ?? p.runtime}` : p.reason}
                </span>
              </button>
            ))}
            {!team && (
              <button
                role="radio"
                disabled={busy}
                aria-checked={custom}
                className={`preset${custom ? " is-on" : ""}`}
                onClick={() => setChoice(CUSTOM)}
              >
                <span className="preset-title">自定义</span>
                <span className="preset-meta">自选节点、工作区和运行时</span>
              </button>
            )}
          </div>
        )}

        {team && !selected && (
          <label className="team-switch">
            <input
              type="checkbox"
              disabled={busy || !preset?.available}
              checked={autoStart}
              onChange={(e) => setAutoStartLead(e.target.checked ? choice : null)}
            />
            <span>计划出来后直接开始（不等我确认）</span>
          </label>
        )}
        {!flow && ((!selected && custom) || conv) && (
          <div className={`handoff-grid${conv ? "" : " no-ctx"}${custom ? "" : " ctx-only"}`}>
            {!selected && custom && <>{targetFields}</>}
            {conv && (
              <label>
                <span>带上最近消息</span>
                <input
                  type="number"
                  disabled={busy}
                  min={1}
                  max={200}
                  value={ctxN}
                  onChange={(e) => setCtxN(Math.max(1, Math.min(200, Number(e.target.value) || 0)))}
                />
              </label>
            )}
          </div>
        )}
        <p className="handoff-hint">
          {!selected && team && (
            <>
              <span role="status" style={{ overflowWrap: "anywhere" }}>
                {autoStart ? `${display(choice)} 出计划后将直接分派。` : "计划推送给你，确认后才分派。"}
                {autoStartLead && !autoStart && `切回 ${display(autoStartLead)} 会恢复直接开始。`}
              </span>
              子任务遵循各自运行时的权限设置，全部结束后自动交回主 Agent 汇总。
            </>
          )}
          {selected
            ? "执行沿用各节点的权限设置。"
            : effRuntime === "agy"
            ? "Antigravity CLI 使用终端沙箱和本机权限设置，不向此处推送逐步审批。"
            : team
            ? ""
            : effRuntime === "codex"
            ? "Codex 在 workspace-write 沙箱里运行（只能写任务工作区、默认不联网），不逐步审批。"
            : "有副作用的操作会推送审批；只读工具、工作区内改文件、白名单命令自动放行。"}
          {conv
            ? flow
              ? " 最近 30 条消息会发给第一步的模型，后续步骤会收到上一步结果。"
              : " 会话内容会作为上下文发给模型。"
            : ""}
        </p>
        {loadErr && (
          <div role="status" className="composer-err handoff-err">
            {loadErr}
          </div>
        )}
        {err && (
          <div role="alert" className="composer-err handoff-err">
            {err}
          </div>
        )}
      </div>
      <div className="handoff-foot">
        <button className="btn btn-quiet" disabled={busy} onClick={discard}>
          {hasRestorableDraft ? "放弃草稿" : "取消"}
        </button>
        {busy && (
          <span className="handoff-progress" role="status">
            <LoaderCircle size={16} aria-hidden="true" />
            <span title={recipient}>{recipient}</span>
          </span>
        )}
        <button
          ref={submitButton}
          className="btn btn-primary"
          disabled={!canSubmit || (!flow && !instruction.trim())}
          aria-disabled={busy || undefined}
          onClick={submit}
          title={
            guardBlocked
              ? "请先核对最新待办状态并勾选确认"
              : !ready
              ? selected
                ? templateAvail.blockReason || "当前模板不可用"
                : custom
                ? chosen
                  ? "暂无可用工具"
                  : "没有在线节点"
                : preset?.reason ?? "选择一个 Agent"
              : flow
              ? "Ctrl / ⌘ + Enter"
              : "Enter 提交，Shift+Enter 换行"
          }
        >
          {busy
            ? "创建中…"
            : flow
            ? "运行工作流"
            : selected?.kind === "team"
            ? "生成计划"
            : selected
            ? "派活"
            : team
            ? autoStart
              ? "生成计划并执行"
              : "生成计划待确认"
            : conv
            ? "交给 Agent"
            : "创建"}
        </button>
      </div>
    </ActionDialog>
  );
}
