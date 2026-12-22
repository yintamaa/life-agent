import { tr } from "@life-agent/language/locale";
import { useState } from "react";
import { Box } from "lucide-react";
import { ChoiceMenu, type Choice } from "./ChoiceMenu";
import type { ModelCatalog } from "./effort";
export * from "./effort";
export { ChoiceMenu } from "./ChoiceMenu";

export function modelOptions(catalog?: ModelCatalog, defaultLabel = tr("跟随默认")) {
  const models = catalog?.models ?? [];
  const fallback = models.find(model => model.id === catalog?.default);
  const choices: Choice[] = [
    { value: "", label: defaultLabel, detail: fallback?.name || catalog?.default },
    ...models.map(({ id, name }) => ({ value: id, label: name || id, detail: name && name !== id ? id : undefined })),
  ];
  return { choices, models };
}

export function ModelMenu({ label = tr("模型"), catalog, value, disabled, manual, onChange, onCustom, defaultLabel }: {
  label?: string; catalog?: ModelCatalog; value: string; disabled?: boolean; manual: boolean;
  onChange: (value: string) => void; onCustom: () => void; defaultLabel?: string;
}) {
  const { choices, models } = modelOptions(catalog, defaultLabel);
  const selected = models.find(model => model.id === (value || catalog?.default));
  const full = selected?.name || selected?.id || value || catalog?.default || tr("默认模型");
  const short = full.split(" · ")[0];
  const ambiguous = models.some(model => model !== selected && (model.name || model.id).split(" · ")[0] === short);
  const summary = manual ? tr("自定义模型") : ambiguous ? full : short;
  const name = [label, !manual && !value && choices[0].label, manual ? value || summary : full].filter(Boolean).join("，");
  return <ChoiceMenu label={label} choices={choices} value={manual ? "@custom" : value}
    icon={<Box size={15} aria-hidden/>} summary={summary} accessibleName={name}
    badge={!manual && !value && catalog?.default ? tr("默认") : undefined}
    searchLabel={models.length > 7 ? tr("搜索模型名称或 ID") : undefined} disabled={disabled} onChange={onChange} custom={onCustom}/>;
}

export function ModelIdInput({ value, onChange, disabled, autoFocus, placeholder = tr("模型 ID") }: {
  value: string; onChange: (value: string) => void; disabled?: boolean; autoFocus?: boolean; placeholder?: string;
}) {
  return <input autoFocus={autoFocus} className="custom-model" aria-label={tr("模型 ID")} disabled={disabled} maxLength={128}
    placeholder={placeholder} value={value} onChange={event => onChange(event.target.value.trim())}
    onKeyDown={event => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
    }}/>;
}

export function ModelPicker({ catalog, value, onChange, disabled = false }: {
  disabled?: boolean;
  catalog?: ModelCatalog;
  value: string;
  onChange: (value: string) => void;
}) {
  const [typing, setManual] = useState(false);
  // A restored model may arrive before its catalog. Do not steal message focus.
  const manual = typing || (!!value && !!catalog && !catalog.models?.some(model => model.id === value));
  return <div className="session-model-picker">
    <ModelMenu catalog={catalog} value={value} disabled={disabled} manual={manual}
      onChange={id => { setManual(false); onChange(id); }}
      onCustom={() => { if (!manual) { setManual(true); onChange(""); } }}/>
    {manual && <ModelIdInput autoFocus={typing} disabled={disabled} placeholder={tr("留空使用默认模型")} value={value} onChange={onChange}/>}
  </div>;
}
