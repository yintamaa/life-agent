import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api, isMock, req } from "../api";
import { RUNTIME_LABEL } from "../lib/task";
import type { ModelChoice } from "../types";
import "./assistant-models.css";

type Catalog = {
  runtime: string; default?: string; effort?: string; can_effort: boolean;
  models?: { id: string; name: string; efforts?: string[]; default_effort?: string }[];
};
const defaults: ModelChoice = { model: "", effort: "" };
const custom = "@custom";
const levels: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高",
  xhigh: "很高", max: "最高", ultra: "超高", persistent: "持续",
};

export function useAssistantModels(saved: ModelChoice | undefined, busy: boolean) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [retry, refresh] = useState(0);
  const [draft, setDraft] = useState<ModelChoice>();
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (isMock()) return;
    const controller = new AbortController();
    setFailed(false);
    req<Catalog>("/api/assistant/models", { signal: controller.signal })
      .then(setCatalog).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [retry]);

  const choice = draft ?? saved ?? defaults;
  const models = catalog?.models ?? [];
  const current = models.find(m => m.id === (choice.model || catalog?.default));
  const manual = typing || (!!choice.model && !current && !!catalog);
  const efforts = current?.efforts ?? ["low", "medium", "high", "xhigh", "max"];
  const effort = catalog?.effort || current?.default_effort;
  const incomplete = manual && !choice.model.trim();
  const picker = isMock() ? null : <div className="assistant-models">
    {catalog ? <>
      <span className="model-runtime">{RUNTIME_LABEL[catalog.runtime] ?? catalog.runtime}</span>
      <label title="选择小刺下一条消息的模型">
        <select aria-label="小刺模型" disabled={busy} value={manual ? custom : choice.model}
          onChange={e => {
            const id = e.target.value;
            setTyping(id === custom);
            setDraft({ model: id === custom ? "" : id, effort: "" });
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
          <option value="">推理 · 默认{effort ? " (" + effort + ")" : ""}</option>
          {choice.effort && !efforts.includes(choice.effort) && <option value={choice.effort}>{choice.effort}</option>}
          {efforts.map(v => <option key={v} value={v}>{levels[v] ? levels[v] + " · " : ""}{v}</option>)}
        </select><ChevronDown size={12}/>
      </label>}
      {!models.length && <small>未取得目录，可输入模型 ID</small>}
    </> : failed ? <button type="button" onClick={() => refresh(v => v + 1)}>重试加载模型</button>
      : <small>{choice.model || "跟随默认模型"}</small>}
  </div>;
  return { picker, incomplete, send: (text: string) =>
    api.ask(text, draft ?? saved, catalog?.runtime).then(task => {
      setDraft(undefined);
      setTyping(false);
      return task;
    }) };
}
