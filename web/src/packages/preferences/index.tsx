import { useState } from "react";
import "./preferences.css";

type Page = { key: string; label: string };
export type Preferences = { start: string; groupSize: number; refreshSeconds: number };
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
    refreshSeconds: intervals.find(n => n === value.refreshSeconds) ?? 30,
  };
}

export function subscribePreferences(pages: readonly Page[], onChange: (next: Preferences) => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey) return;
    onChange(readPreferences(pages));
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function PreferenceFields({ pages, value, onChange }: {
  pages: readonly Page[];
  value: Preferences;
  onChange: (next: Preferences) => void;
}) {
  const [feedback, setFeedback] = useState<"saved" | "failed">();
  function update(next: Preferences) {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { setFeedback("failed"); return; }
    onChange(next);
    setFeedback("saved");
  }
  return <div className="pref-fields">
    <label>默认打开页
      <select value={value.start} onChange={e => update({ ...value, start: e.target.value })}>
        {pages.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>
    </label>
    <label>桌面侧栏每组会话
      <select value={value.groupSize} onChange={e => update({ ...value, groupSize: Number(e.target.value) })}>
        {sizes.map(n => <option key={n} value={n}>{n} 条</option>)}
      </select>
    </label>
    <label>任务与节点刷新间隔
      <select value={value.refreshSeconds} onChange={e => update({ ...value, refreshSeconds: Number(e.target.value) })}>
        {intervals.map(n => <option key={n} value={n}>{n} 秒</option>)}
      </select>
    </label>
    <small role="status">{feedback === "failed" ? "无法保存，已保留原值。请允许浏览器存储后重新选择。" :
      feedback === "saved" ? "已保存到当前浏览器" : "更改会自动保存在当前浏览器"}</small>
  </div>;
}
export { ConfigForm, changes, type Snapshot, type Change } from "./ConfigForm";
