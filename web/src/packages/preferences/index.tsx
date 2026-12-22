import { tr } from "@life-agent/language/locale";
import { SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import "./preferences.css";

type Page = { key: string; label: string };
export type Preferences = { start: string; groupSize: number; compactSessions: boolean; refreshSeconds: number };
const sizes = [4, 8, 12, 20];
const intervals = [15, 30, 60, 120];
const storageKey = "life-agent.preferences.v1";

export function readPreferences(pages: readonly Page[]): Preferences {
  let value: Partial<Preferences> = {};
  try { value = JSON.parse(localStorage.getItem(storageKey) || "{}") ?? {}; }
  catch { /* Storage can be unavailable or corrupt. */ }
  return {
    start: pages.find(p => p.key === value.start)?.key ?? pages[0].key,
    groupSize: sizes.find(n => n === value.groupSize) ?? 8,
    compactSessions: value.compactSessions === true,
    refreshSeconds: intervals.find(n => n === value.refreshSeconds) ?? 30,
  };
}

export interface PreferenceEditor {
  value: Preferences;
  onChange: (next: Preferences) => void;
}

function usePreferenceEditor(onChange: PreferenceEditor["onChange"]) {
  const [feedback, setFeedback] = useState<"saved" | "failed">();
  function update(next: Preferences) {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { setFeedback("failed"); return; }
    onChange(next);
    setFeedback("saved");
  }
  return { update, feedback };
}

type DisplayProps = PreferenceEditor & { picker?: boolean };

export function SessionDisplayOptions({ value, onChange, picker = false }: DisplayProps) {
  const { update, feedback } = usePreferenceEditor(onChange);
  return <>
    <span>{picker ? tr("每次显示") : tr("每组显示")}</span>
    <div>{sizes.map(size => <button type="button" key={size} aria-pressed={value.groupSize === size}
      onClick={() => update({ ...value, groupSize: size })}>{tr("{0} 条", size)}</button>)}</div>
    <label>{tr("紧凑模式")}<input type="checkbox" checked={value.compactSessions}
      onChange={event => update({ ...value, compactSessions: event.target.checked })}/></label>
    {feedback === "failed" && <span role="alert">{tr("未保存，请允许本机存储后重试")}</span>}
  </>;
}

export function SessionDisplay(props: DisplayProps) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  return <div ref={container} className="session-display" onKeyDown={event => {
    if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button type="button" ref={trigger} aria-label={tr("会话显示")} title={tr("会话显示 · 条数和紧凑模式")}
      aria-controls={open ? id : undefined} aria-expanded={open} onClick={() => setOpen(!open)}>
      <SlidersHorizontal size={15} aria-hidden/>
    </button>
    {open && <div className="session-display-panel" id={id} role="group" aria-label={tr("会话显示选项")}>
      <SessionDisplayOptions {...props}/>
    </div>}
  </div>;
}

export function PreferenceFields({ pages, value, onChange, mobile = false }: PreferenceEditor & {
  pages: readonly Page[];
  mobile?: boolean;
}) {
  const { update, feedback } = usePreferenceEditor(onChange);
  return <div className="pref-fields">
    <label>{tr("默认打开")}
      <select value={value.start} onChange={e => update({ ...value, start: e.target.value })}>
        {pages.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>
    </label>
    <label>{tr("状态刷新间隔")}
      <select value={value.refreshSeconds} onChange={e => update({ ...value, refreshSeconds: Number(e.target.value) })}>
        {intervals.map(n => <option key={n} value={n}>{n} {tr("秒")}</option>)}
      </select>
    </label>
    <small role="status">{feedback === "failed" ? tr("无法保存，已保留原值。请允许浏览器存储后重新选择。") :
      feedback === "saved" ? tr("已保存在本机") : mobile ? tr("更改会自动保存在这台手机上") : tr("更改会自动保存在当前浏览器")}</small>
  </div>;
}
export { ConfigForm, durationLabel, type Group } from "./ConfigForm";
export { useConfigEditor, changes, type Snapshot, type Change, type Field } from "./editor";
export { SettingsDirectory, filterCategories, type SettingLink, type Category } from "./SettingsDirectory";
