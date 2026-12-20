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

export function EffortPicker({ catalog, model, value, onChange, disabled, retry }: {
  catalog?: ModelCatalog; model?: string; value: string; onChange: (level: string) => void;
  disabled?: boolean; retry?: () => void;
}) {
  if (!catalog) return <span className="effort-hint" role="status">读取思考等级…</span>;
  const { levels, defaultLevel } = effortOptions(catalog, model);
  const unavailable = !catalog.can_effort || !levels.length;
  const native = catalog.runtime === "traecli" || catalog.runtime === "t3";
  const hint = native ? "思考等级由原工具管理" : catalog.warning || (!catalog.can_effort ? "节点不支持调整思考等级" : "当前模型没有提供思考等级");
  // Android WebView exposes only the accessible name of a collapsed select.
  // Include its value so a screen reader can confirm the next message's level.
  const current = value ? effortName(value) + (levels.includes(value) ? "" : "（请重选）")
    : "默认" + (defaultLevel ? "（" + effortName(defaultLevel) + "）" : "");
  return <>
    {(!unavailable || value) && <label className="effort-select" title="下一条消息的思考等级">
      <select aria-label={"思考等级，" + current} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
        <option value="">思考 · 默认{defaultLevel ? "（" + effortName(defaultLevel) + "）" : ""}</option>
        {value && !levels.includes(value) && <option value={value} disabled>思考 · {effortName(value)}（请重选）</option>}
        {!unavailable && levels.map(level => <option key={level} value={level}>思考 · {effortName(level)}{level !== effortName(level) && " / " + level}</option>)}
      </select>
    </label>}
    {unavailable && <span className="effort-hint" role="status">{hint}
      {!native && retry && <button type="button" disabled={disabled} onClick={retry}>重试</button>}
    </span>}
  </>;
}
