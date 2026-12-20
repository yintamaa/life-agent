import { useState } from "react";
import type { ModelCatalog } from "./effort";
import "./picker.css";
export * from "./effort";

export function ModelPicker({ catalog, value, onChange, disabled = false }: {
  disabled?: boolean;
  catalog?: ModelCatalog;
  value: string;
  onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(false);
  return <div className="session-model-picker">
    <label>模型
      <select disabled={disabled} value={manual ? "@custom" : value} onChange={e => {
        const custom = e.target.value === "@custom";
        setManual(custom);
        onChange(custom ? "" : e.target.value);
      }}>
        <option value="">跟随默认{catalog?.default ? " · " + catalog.default : ""}</option>
        {catalog?.models?.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
        <option value="@custom">输入模型 ID</option>
      </select>
    </label>
    {manual && <label>模型 ID<input disabled={disabled} maxLength={128} placeholder="留空使用默认模型" value={value}
      onChange={e => onChange(e.target.value.trim())}/></label>}
    {catalog?.warning && <small role="status">{catalog.warning}</small>}
  </div>;
}
