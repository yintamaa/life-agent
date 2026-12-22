import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Monitor, Moon, Palette, Sun } from "lucide-react";
import {
  APPEARANCE_COLORS,
  APPEARANCE_DEFAULTS,
  createAppearanceStore,
  formatAppearanceChoice,
  parseAppearanceChoice,
  type AppearanceChoice,
  type AppearanceMode,
} from "./sync";
import "./appearance.css";

const modeIcons: Record<AppearanceMode, typeof Monitor> = {
  auto: Monitor,
  light: Sun,
  dark: Moon,
};
const modes = [
  ["auto", "跟随系统", modeIcons.auto],
  ["light", "浅色", modeIcons.light],
  ["dark", "深色", modeIcons.dark],
] as const;

const key = "life-agent.appearance.v1";
const store = createAppearanceStore(APPEARANCE_DEFAULTS);
let current: AppearanceChoice = APPEARANCE_DEFAULTS;
let initialized = false;

function apply(choice: AppearanceChoice) {
  current = choice;
  const root = document.documentElement;
  const dark = choice.mode === "auto" ? matchMedia("(prefers-color-scheme: dark)").matches : choice.mode === "dark";
  const [, , ink, highlight] = APPEARANCE_COLORS.find(([id]) => id === choice.color)!;
  root.dataset.mode = dark ? "dark" : "light";
  root.dataset.palette = choice.color;
  root.style.setProperty("--theme-ink", ink);
  root.style.setProperty("--theme-highlight", highlight);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", getComputedStyle(root).backgroundColor);
}

export function initAppearance() {
  try {
    const parsed = parseAppearanceChoice(localStorage.getItem(key));
    if (parsed) store.commitPersisted(parsed);
  } catch { /* Storage is optional. */ }
  apply(store.getState().choice);
  if (initialized) return;
  initialized = true;
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => apply(current));
  window.addEventListener("storage", event => {
    if (event.key !== key) return;
    const { applied, snapshot } = store.receiveStorage(event.newValue);
    if (applied && !document.querySelector("dialog.appearance[open]")) {
      apply(snapshot.choice);
    }
  });
}

export function AppearancePicker({ variant = "icon" }: { variant?: "icon" | "row" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const snapshot = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [draft, setDraft] = useState(snapshot.choice);
  const [saveFailures, setSaveFailures] = useState(0);

  useEffect(() => {
    const element = dialog.current;
    return () => { if (element?.open) apply(store.getState().choice); };
  }, []);

  function openDialog() {
    setDraft(store.getState().choice);
    setSaveFailures(0);
    dialog.current?.showModal();
  }
  function preview(next: AppearanceChoice) {
    setDraft(next);
    apply(next);
  }
  function closeDialog() {
    dialog.current?.close();
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function acceptSessionOnly() {
    store.commitSessionOnly(draft);
    apply(draft);
    closeDialog();
  }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(draft)); }
    catch {
      setSaveFailures(count => count + 1);
      return;
    }
    store.commitPersisted(draft);
    apply(draft);
    closeDialog();
  }

  const summary = formatAppearanceChoice(snapshot.choice);
  const iconTitle = `外观与主题（${summary}${snapshot.sessionOnly ? " · 仅本次使用" : ""}）`;

  return <>
    {variant === "row" ? (
      <div className="appearance-row">
        <div className="appearance-row-info">
          <strong>外观与主题</strong>
          <span className="appearance-row-summary">
            {summary}
            {snapshot.sessionOnly && <em className="appearance-badge">仅本次使用</em>}
          </span>
          {snapshot.sessionOnly && snapshot.externalUpdate && (
            <small role="status">其他标签页已更新外观，当前页保留临时设置。</small>
          )}
        </div>
        <button
          ref={trigger}
          type="button"
          className="appearance-row-btn"
          aria-haspopup="dialog"
          onClick={openDialog}
        >
          更改外观
        </button>
      </div>
    ) : (
      <button
        ref={trigger}
        type="button"
        className={`appearance-open${snapshot.sessionOnly ? " is-session-only" : ""}`}
        aria-label="外观与主题"
        title={iconTitle}
        aria-haspopup="dialog"
        onClick={openDialog}
      >
        <Palette size={18}/>
      </button>
    )}
    <dialog className="appearance" ref={dialog} aria-label="外观与主题" onClose={() => apply(store.getState().choice)}
      onKeyDown={e => e.stopPropagation()}>
      <h2>外观与主题</h2>
      <fieldset><legend>明暗</legend>
        <div className="appearance-modes">{modes.map(([id, name, Icon]) =>
          <button key={id} type="button" aria-pressed={draft.mode === id} onClick={() => preview({ ...draft, mode: id })}>
            <Icon size={16}/>{name}
          </button>)}</div>
      </fieldset>
      <fieldset><legend>配色</legend>
        <div className="appearance-colors">{APPEARANCE_COLORS.map(([id, name, ink, highlight]) =>
          <button key={id} type="button" aria-pressed={draft.color === id} onClick={() => preview({ ...draft, color: id })}>
            <span style={{ background: 'linear-gradient(135deg, ' + ink + ' 56%, ' + highlight + ' 56%)' }}>
              {draft.color === id && <Check size={16} strokeWidth={3}/>}
            </span>{name}
          </button>)}</div>
      </fieldset>
      {saveFailures > 0 && <div className="appearance-error">
        <p key={saveFailures} role="alert">未能保存外观。可以重试，或仅在本次使用，刷新后恢复原设置。</p>
        <button type="button" onClick={acceptSessionOnly}>仅本次使用</button>
      </div>}
      <footer>
        <button type="button" onClick={() => preview(APPEARANCE_DEFAULTS)}>恢复默认</button>
        <button type="button" onClick={closeDialog}>取消</button>
        <button type="button" onClick={save}>{saveFailures > 0 ? "重试保存" : "应用"}</button>
      </footer>
    </dialog>
  </>;
}
