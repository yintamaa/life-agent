import { useRef, useState } from "react";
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

export function PreferenceFields({ pages, value, onChange }: {
  pages: readonly Page[];
  value: Preferences;
  onChange: (next: Preferences) => void;
}) {
  const [pending, setPending] = useState<Preferences | null>(null);
  const [failures, setFailures] = useState(0);
  const [status, setStatus] = useState<"" | "saved" | "session">("");
  const lastField = useRef<keyof Preferences>("start");
  const startRef = useRef<HTMLSelectElement>(null);
  const groupRef = useRef<HTMLSelectElement>(null);
  const refreshRef = useRef<HTMLSelectElement>(null);

  const shown = pending ?? value;

  function focusLastField() {
    const map = { start: startRef, groupSize: groupRef, refreshSeconds: refreshRef };
    map[lastField.current].current?.focus();
  }

  function persist(next: Preferences) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setPending(next);
      setFailures(n => n + 1);
      setStatus("");
      return;
    }
    setPending(null);
    setFailures(0);
    onChange(next);
    setStatus("saved");
  }

  function update<K extends keyof Preferences>(field: K, nextValue: Preferences[K]) {
    lastField.current = field;
    const next: Preferences = { ...(pending ?? value), [field]: nextValue };
    persist(next);
  }

  function applySessionOnly() {
    if (!pending) return;
    onChange(pending);
    setPending(null);
    setFailures(0);
    setStatus("session");
    requestAnimationFrame(focusLastField);
  }

  function revertPending() {
    setPending(null);
    setFailures(0);
    setStatus("");
    requestAnimationFrame(focusLastField);
  }

  return <div className="pref-fields">
    <label>默认打开页
      <select ref={startRef} value={shown.start} onChange={e => update("start", e.target.value)}>
        {pages.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>
    </label>
    <label>桌面侧栏每组会话
      <select ref={groupRef} value={shown.groupSize} onChange={e => update("groupSize", Number(e.target.value))}>
        {sizes.map(n => <option key={n} value={n}>{n} 条</option>)}
      </select>
    </label>
    <label>任务与节点刷新间隔
      <select ref={refreshRef} value={shown.refreshSeconds} onChange={e => update("refreshSeconds", Number(e.target.value))}>
        {intervals.map(n => <option key={n} value={n}>{n} 秒</option>)}
      </select>
    </label>
    {pending ? (
      <div className="pref-alert" role="alert" key={failures}>
        <p>
          尚未保存到当前浏览器（更改待确认{failures > 1 ? ` · 第 ${failures} 次失败` : ""}）。
          请允许浏览器存储后重试，或仅在本次会话使用。
        </p>
        <div className="pref-alert-actions">
          <button type="button" className="pref-btn-primary" onClick={() => persist(pending)}>重试保存</button>
          <button type="button" onClick={applySessionOnly}>仅本次使用</button>
          <button type="button" onClick={revertPending}>恢复原值</button>
        </div>
      </div>
    ) : (
      <small role="status">
        {status === "saved"
          ? "已保存到当前浏览器"
          : status === "session"
          ? "仅本次会话生效，刷新后恢复原设置"
          : "更改会自动保存在当前浏览器"}
      </small>
    )}
  </div>;
}

export { ConfigForm, changes, type Snapshot, type Change } from "./ConfigForm";
export {
  configChanges,
  createConfigDraftStore,
  defaultConfigDraftStore,
  reconcileConfigSnapshot,
  resolveConfigConflict,
  type ConfigConflict,
  type ConfigDraftStore,
  type ReconcileResult,
  type StoredConfigDraft,
} from "./configDraft";
