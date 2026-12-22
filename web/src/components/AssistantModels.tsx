import { createSubmissionGroup } from "../packages/composer/submission";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ChevronDown } from "lucide-react";
import { api, isMock, req } from "../api";
import { RUNTIME_LABEL } from "../lib/task";
import type { AssistantState, ModelChoice } from "../types";
import "./assistant-models.css";

type Catalog = {
  runtime: string; verification_required?: boolean; warning?: string; default?: string; effort?: string; can_effort: boolean;
  models?: { id: string; name: string; efforts?: string[]; default_effort?: string }[];
};
const defaults: ModelChoice = { model: "", effort: "" };
const custom = "@custom";
const levels: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高",
  xhigh: "很高", max: "最高", ultra: "超高", persistent: "持续",
};

const entry = createSubmissionGroup();
export const assistantSubmissions = { today: entry(), chat: entry(), priority: entry() };

// Keep an explicit model selection with its draft, only for the same main session.
type Selection = { session: string; target: string; draft?: ModelChoice; typing: boolean };
function modelDraft() {
  let value: Selection | undefined;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => value,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    set(next?: Selection) {
      value = next;
      listeners.forEach(notify => notify());
    },
  };
}
const selections = { today: modelDraft(), chatCurrent: modelDraft(), chatNew: modelDraft() };

export function useAssistantModels(
  state: AssistantState | null | undefined,
  busy: boolean,
  source: "today" | "chat",
  fresh = false,
  slotOverride?: keyof typeof selections,
) {
  const active = state?.main?.runtime || state?.runtime;
  const slot: keyof typeof selections = slotOverride ?? (source === "chat" ? (fresh ? "chatNew" : "chatCurrent") : "today");
  const store = selections[slot];
  const stored = useSyncExternalStore(store.subscribe, store.snapshot);
  const session = JSON.stringify([state?.main?.id, active]);
  const selected = stored?.session === session ? stored : undefined;
  const { target = "", draft, typing = false } = selected ?? {};
  const setDraft = (next: ModelChoice, manual = typing) =>
    store.set({ session, target, draft: next, typing: manual });
  const runtime = target || active;
  const switching = !!state?.main && runtime !== active;
  const parked = state?.main?.team?.sessions?.[runtime ?? ""] ?? state?.main?.team?.parked;
  const saved = runtime === active ? state?.choice : parked?.runtime === runtime ? parked?.choice : undefined;
  const baselineChoice = saved ?? defaults;
  const hasCustomChoice = !!selected && (
    (!!runtime && runtime !== active) ||
    typing ||
    (!!draft && (draft.model !== baselineChoice.model || draft.effort !== baselineChoice.effort))
  );
  const locked = !!state?.busy || !!state?.queued;
  const [loaded, setCatalog] = useState<Catalog>();
  const catalog = loaded?.runtime === runtime ? loaded : undefined;
  const [failed, setFailed] = useState(false);
  const [retry, refresh] = useState(0);
  const available = state?.runtimes && runtime ? state.runtimes.includes(runtime) : state?.agent_ready;
  useEffect(() => {
    if (isMock() || !runtime || !available) return;
    const controller = new AbortController();
    setFailed(false);
    req<Catalog>("/api/assistant/models?runtime=" + encodeURIComponent(runtime), { signal: controller.signal })
      .then(setCatalog).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [retry, runtime, available]);

  // A different tab can change the active runtime while this page is open.
  useEffect(() => {
    if (state && stored && stored.session !== session) store.set();
  }, [state, stored, session, store]);

  const choice = draft ?? saved ?? defaults;
  const models = catalog?.models ?? [];
  const current = models.find(m => m.id === (choice.model || catalog?.default));
  const manual = typing || (!!choice.model && !current && !!catalog);
  const efforts = current?.efforts ?? [...(runtime === "agy" ? ["none"] : []), "low", "medium", "high", "xhigh", "max"];
  const effort = catalog?.effort || current?.default_effort;
  const native = runtime === "t3" || runtime === "traecli";
  const incomplete = !state || (native && !catalog) || !!catalog?.verification_required || (runtime === "agy" && !catalog && !failed) || available === false || (manual && !choice.model.trim()) || (switching && locked);
  const picker = isMock() ? null : <div className="assistant-models">
    {runtime && <label className="runtime-choice" title={locked ? "本轮结束后可以切换运行时" : "选择小刺运行时"}>
      <select aria-label="小刺运行时" value={runtime} disabled={busy || locked || !state?.runtimes?.length}
        onChange={e => { store.set({ session, target: e.target.value, typing: false }); }}>
        {!state?.runtimes?.includes(runtime) && <option value={runtime} disabled>{RUNTIME_LABEL[runtime] ?? runtime} · 不可用</option>}
        {state?.runtimes?.map(id => <option key={id} value={id}>{RUNTIME_LABEL[id] ?? id}</option>)}
      </select><ChevronDown size={12}/>
    </label>}
    {catalog && native ? <>
      {catalog.warning ? <small className="runtime-hint" role="status">{catalog.warning} <button type="button" onClick={() => refresh(v => v + 1)}>重新检测</button></small> :
        <small className="runtime-hint">{catalog.default && catalog.default + " · "}{runtime === "t3" ? "沿用 T3 的权限和线程设置，停止等待后任务可能仍在运行。" : "使用 TRAE CLI 的工作区沙箱。"}</small>}
    </> : catalog ? <>
      <label title="选择小刺下一条消息的模型">
        <select aria-label="小刺模型" disabled={busy} value={manual ? custom : choice.model}
          onChange={e => {
            const id = e.target.value;
            setDraft({ model: id === custom ? "" : id, effort: "" }, id === custom);
          }}>
          <option value="">默认{catalog.default ? " · " + catalog.default : ""}</option>
          {models.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
          <option value={custom}>自定义模型…</option>
        </select><ChevronDown size={12}/>
      </label>
      {manual && <input className="custom-model" aria-label="模型 ID" placeholder="模型 ID" value={choice.model} disabled={busy}
        maxLength={128} onChange={e => setDraft({ ...choice, model: e.target.value.trim() })}/>}
      {catalog.can_effort && <label title="推理强度">
        <select aria-label="推理强度" value={choice.effort} disabled={busy}
          onChange={e => setDraft({ ...choice, effort: e.target.value })}>
          <option value="">{runtime === "codex" ? "推理 · 自动" : "推理 · 默认" + (effort ? " (" + effort + ")" : "")}</option>
          {choice.effort && !efforts.includes(choice.effort) && <option value={choice.effort}>{choice.effort}</option>}
          {efforts.map(v => <option key={v} value={v}>{levels[v] ? levels[v] + " · " : ""}{v}</option>)}
        </select><ChevronDown size={12}/>
      </label>}
      {catalog.warning ? <small role="status">{catalog.warning} <button type="button" onClick={() => refresh(v => v + 1)}>重新检测</button></small> : !models.length && <small>未取得目录，可输入模型 ID</small>}
    </> : failed ? <button type="button" onClick={() => refresh(v => v + 1)}>重试加载模型</button>
      : <small>{choice.model || "跟随默认模型"}</small>}
    {switching && !catalog?.verification_required && <small className="runtime-hint">{locked ? "小刺正在处理消息，本轮结束后可切换。" : fresh ? "新话题将使用 " + RUNTIME_LABEL[runtime!] :
      "发送时切换到 " + RUNTIME_LABEL[runtime!] + "，带上最近对话和未完成任务。切回可继续原会话。"}</small>}
  </div>;
  return { picker, incomplete, available, switching, hasCustomChoice, send: (text: string, mode?: string, question?: string, goal_mode?: string, goal_limit?: number) => {
    const sendNewTopic = !!fresh && !!state?.main && !mode && !question;
    return api.ask(text, choice, runtime, switching ? state?.main?.id : undefined, {
      main_id: state?.main?.id,
      mode: sendNewTopic ? "new_topic" : mode,
      ticket: mode === "steer" ? state?.ticket : undefined,
      question,
      goal_mode,
      goal_limit,
    }).then(task => {
      if (store.snapshot()?.session === session) store.set();
      return task;
    });
  } };
}
