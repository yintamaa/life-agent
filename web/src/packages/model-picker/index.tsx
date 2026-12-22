import { useEffect, useState } from "react";
import "./picker.css";

export interface ModelCatalog {
  default?: string;
  models?: { id: string; name?: string }[];
  warning?: string;
}

export function ModelPicker({ load, value, onChange, disabled = false }: {
  disabled?: boolean;
  load: (signal: AbortSignal) => Promise<ModelCatalog>;
  value: string;
  onChange: (value: string) => void;
}) {
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [manual, setManual] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setCatalog(data);
    }).catch(() => {
      if (!controller.signal.aborted) setCatalog({ warning: "无法获取模型列表，可用默认模型或输入模型 ID" });
    });
    return () => controller.abort();
  }, [load]);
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
