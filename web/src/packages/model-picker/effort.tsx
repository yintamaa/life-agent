import { Gauge } from "lucide-react";
import { ChoiceMenu } from "./ChoiceMenu";
import "./effort.css";

export interface ModelCatalog {
  runtime?: string;
  default?: string;
  effort?: string;
  can_effort?: boolean;
  verification_required?: boolean;
  models?: { id: string; name?: string; efforts?: string[]; default_effort?: string }[];
  warning?: string;
}

const names: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "很高",
  max: "最高", ultra: "超高", persistent: "持续",
};
export const effortName = (value: string) => Object.prototype.hasOwnProperty.call(names, value) ? names[value] : value || "默认";

export function effortOptions(catalog: ModelCatalog, model = "") {
  const selected = catalog.models?.find(item => item.id === (model || catalog.default));
  const fallback = catalog.runtime === "agy" ? ["none", "low", "medium", "high", "xhigh", "max"]
    : catalog.runtime === "claude-code" ? ["low", "medium", "high", "xhigh", "max"] : [];
  const levels = selected?.efforts ?? fallback;
  const configured = !model || model === catalog.default ? catalog.effort : "";
  const defaultLevel = [configured, selected?.default_effort].find(level => level && levels.includes(level)) || "";
  return { levels: [...new Set(levels.filter(Boolean))], defaultLevel };
}

export function EffortMenu({ levels, defaultLevel, value, onChange, disabled, pending = false }: {
  levels: string[]; defaultLevel?: string; value: string; onChange: (level: string) => void;
  disabled?: boolean; pending?: boolean;
}) {
  const invalid = !!value && !levels.includes(value);
  const fallback = defaultLevel ? effortName(defaultLevel) : "";
  const current = value ? effortName(value) + (invalid ? "（请重选）" : "") :
    pending ? "选择等级" : "默认" + (fallback ? `（${fallback}）` : "");
  return <ChoiceMenu label="思考等级" icon={<Gauge size={16} aria-hidden/>} disabled={disabled}
    accessibleName={"思考等级，" + (pending && value ? "待应用 " : "") + current}
    prefix={pending && !value ? undefined : "思考 · "} summary={value || pending ? current : fallback || "默认"}
    badge={!pending && !value && fallback ? "默认" : undefined}
    title={pending ? `选择待应用的思考等级 · ${current}` : `下一条消息的思考等级 · ${current}`}
    value={value} onChange={onChange} choices={[
      { value: "", label: pending ? "取消选择" : "跟随默认", detail: pending ? undefined : fallback },
      ...(invalid ? [{ value, label: current, disabled: true }] : []),
      ...levels.map(level => ({ value: level, label: effortName(level), detail: effortName(level) !== level ? level : undefined })),
    ]}/>;
}

export function EffortPicker({ catalog, model, value, onChange, disabled, retry }: {
  catalog?: ModelCatalog; model?: string; value: string; onChange: (level: string) => void;
  disabled?: boolean; retry?: () => void;
}) {
  if (!catalog) return <span className="effort-hint" role="status">读取思考等级…</span>;
  const { levels, defaultLevel } = effortOptions(catalog, model);
  const unavailable = !catalog.can_effort || !levels.length;
  const native = catalog.runtime === "traecli" || catalog.runtime === "t3";
  const hint = native ? "思考等级由原工具管理" : catalog.warning || (!catalog.can_effort ? "节点不支持调整思考等级" : "当前模型没有提供思考等级");
  return <>
    {(!unavailable || value) && <EffortMenu levels={unavailable ? [] : levels} defaultLevel={defaultLevel}
      value={value} onChange={onChange} disabled={disabled}/>}
    {(unavailable || !!catalog.warning) && <span className="effort-hint" role="status">{hint}
      {!native && retry && <button type="button" disabled={disabled} onClick={retry}>重试</button>}
    </span>}
  </>;
}
