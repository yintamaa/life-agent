import { tr } from "@life-agent/language/locale";
import { Gauge } from "lucide-react";
import { ChoiceMenu } from "./ChoiceMenu";
import "./effort.css";

export interface ModelCatalog {
  runtime?: string;
  default?: string;
  effort?: string;
  workspace_effort?: string;
  can_effort?: boolean;
  verification_required?: boolean;
  models?: { id: string; name?: string; efforts?: string[]; default_effort?: string }[];
  warning?: string;
}

const names: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "很高",
  max: "最高", ultra: "超高", persistent: "持续",
};
export const effortName = (value: string) => Object.prototype.hasOwnProperty.call(names, value) ? tr(names[value]) : value || tr("默认");

export function effortOptions(catalog: ModelCatalog, model = "") {
  const selected = catalog.models?.find(item => item.id === (model || catalog.default));
  const fallback = catalog.runtime === "agy" ? ["none", "low", "medium", "high", "xhigh", "max"]
    : catalog.runtime === "claude-code" ? ["low", "medium", "high", "xhigh", "max"] : [];
  const levels = selected?.efforts ?? fallback;
  const configured = !model || model === catalog.default ? catalog.effort : "";
  const defaultLevel = [catalog.workspace_effort, configured, selected?.default_effort].find(level => level && levels.includes(level)) || "";
  return { levels: [...new Set(levels.filter(Boolean))], defaultLevel };
}

export function EffortMenu({ levels, defaultLevel, value, onChange, disabled, pending = false, workspace, settingsHref }: {
  levels: string[]; defaultLevel?: string; value: string; onChange: (level: string) => void;
  disabled?: boolean; pending?: boolean; workspace?: boolean; settingsHref?: string;
}) {
  const invalid = !!value && !levels.includes(value);
  const fallback = defaultLevel ? effortName(defaultLevel) : "";
  const source = workspace ? tr("工作台默认") : tr("默认");
  const current = value ? effortName(value) + (invalid ? tr("（请重选）") : "") :
    pending ? tr("选择等级") : source + (fallback ? tr("（{0}）", fallback) : "");
  return <ChoiceMenu label={tr("思考等级")} icon={<Gauge size={16} aria-hidden/>} disabled={disabled}
    accessibleName={tr("思考等级，") + (pending && value ? tr("待应用") + " " : "") + current}
    prefix={pending && !value ? undefined : tr("思考 ·") + " "} summary={value || pending ? current : fallback || tr("默认")}
    badge={!pending && !value && fallback ? source : undefined}
    link={settingsHref && !pending ? { label: tr("设置默认思考等级"), href: settingsHref } : undefined}
    title={pending ? tr("选择待应用的思考等级 · {0}", current) : tr("下一条消息的思考等级 · {0}", current)}
    value={value} onChange={onChange} choices={[
      { value: "", label: pending ? tr("取消选择") : tr("跟随默认"), detail: pending ? undefined : workspace ? tr("工作台 ·") + " " + fallback : fallback },
      ...(invalid ? [{ value, label: current, disabled: true }] : []),
      ...levels.map(level => ({ value: level, label: effortName(level), detail: effortName(level) !== level ? level : undefined })),
    ]}/>;
}

export function EffortPicker({ catalog, model, value, onChange, disabled, retry, settingsHref }: {
  catalog?: ModelCatalog; model?: string; value: string; onChange: (level: string) => void;
  disabled?: boolean; retry?: () => void; settingsHref?: string;
}) {
  if (!catalog) return <span className="effort-hint is-loading" role="status">{tr("读取思考等级…")}</span>;
  const { levels, defaultLevel } = effortOptions(catalog, model);
  const unavailable = !catalog.can_effort || !levels.length;
  const preferred = catalog.workspace_effort;
  const workspace = !!preferred && levels.includes(preferred);
  const native = catalog.runtime === "traecli" || catalog.runtime === "t3";
  const hint = native ? tr("思考等级由原工具管理") : catalog.warning || (!catalog.can_effort ? tr("节点不支持调整思考等级") : tr("当前模型没有提供思考等级"));
  return <>
    {(!unavailable || value) && <EffortMenu levels={unavailable ? [] : levels} defaultLevel={defaultLevel}
      value={value} onChange={onChange} disabled={disabled} workspace={workspace} settingsHref={settingsHref}/>}
    {!unavailable && !value && preferred && !workspace && <span className="effort-hint" role="status">
      {tr("当前模型不支持工作台默认的「{0}」，跟随工具默认", effortName(preferred))}{defaultLevel && tr("（{0}）", effortName(defaultLevel))}{tr("。")}
    </span>}
    {(unavailable || !!catalog.warning) && <span className="effort-hint" role="status">{hint}
      {!native && retry && <button type="button" disabled={disabled} onClick={retry}>{tr("重试")}</button>}
    </span>}
  </>;
}
