import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { Check, Monitor, Moon, Palette, Sun } from "lucide-react";
import "./appearance.css";

const colors = [
  ["chestnut", "栗子", "#8a5a3c", "#d6a57c"],
  ["pine", "松林", "#146751", "#79d9b1"],
  ["bay", "海湾", "#165e9d", "#86c6ff"],
  ["iris", "紫藤", "#6843a3", "#c7adff"],
  ["berry", "莓果", "#a13258", "#ff9fbc"],
] as const;
const modes = [["auto", "跟随系统", Monitor], ["light", "浅色", Sun], ["dark", "深色", Moon]] as const;
type Choice = { color: typeof colors[number][0]; mode: typeof modes[number][0] };
const key = "life-agent.appearance.v1";
const defaults: Choice = { color: "chestnut", mode: "auto" };
let saved = defaults;
let current = saved;

function apply(choice: Choice) {
  current = choice;
  const root = document.documentElement;
  const dark = choice.mode === "auto" ? matchMedia("(prefers-color-scheme: dark)").matches : choice.mode === "dark";
  const [, , ink, highlight] = colors.find(([id]) => id === choice.color)!;
  root.dataset.mode = dark ? "dark" : "light";
  root.dataset.appearance = choice.mode;
  root.dataset.palette = choice.color;
  root.style.setProperty("--theme-ink", ink);
  root.style.setProperty("--theme-highlight", highlight);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", getComputedStyle(root).backgroundColor);
}

export function initAppearance() {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    if (colors.some(([id]) => id === value?.color) && modes.some(([id]) => id === value?.mode)) saved = value;
  } catch { /* Storage is optional. */ }
  apply(saved);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => apply(current));
}

export function AppearancePicker() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(saved);
  const [saveFailures, setSaveFailures] = useState(0);
  useEffect(() => {
    const element = dialog.current;
    return () => { if (element?.open) apply(saved); };
  }, []);
  function preview(next: Choice) {
    setDraft(next);
    apply(next);
  }
  function acceptDraft() {
    saved = draft;
    dialog.current?.close();
  }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(draft)); }
    catch {
      setSaveFailures(count => count + 1);
      return;
    }
    acceptDraft();
  }
  return <>
    <button className="appearance-open" aria-label={tr("外观与主题")} title={tr("外观与主题")} aria-haspopup="dialog"
      onClick={() => { setDraft(saved); setSaveFailures(0); dialog.current?.showModal(); }}><Palette size={18}/></button>
    <dialog className="appearance" ref={dialog} aria-label={tr("外观与主题")} onClose={() => apply(saved)}
      onKeyDown={e => e.stopPropagation()}>
      <h2>{tr("外观与主题")}</h2>
      <fieldset><legend>{tr("明暗")}</legend>
        <div className="appearance-modes">{modes.map(([id, name, Icon]) =>
          <button key={id} aria-pressed={draft.mode === id} onClick={() => preview({ ...draft, mode: id })}>
            <Icon size={16}/>{tr(name)}
          </button>)}</div>
      </fieldset>
      <fieldset><legend>{tr("配色")}</legend>
        <div className="appearance-colors">{colors.map(([id, name, ink, highlight]) =>
          <button key={id} aria-pressed={draft.color === id} onClick={() => preview({ ...draft, color: id })}>
            <span style={{ background: 'linear-gradient(135deg, ' + ink + ' 56%, ' + highlight + ' 56%)' }}>
              {draft.color === id && <Check size={16} strokeWidth={3}/>}
            </span>{tr(name)}
          </button>)}</div>
      </fieldset>
      {saveFailures > 0 && <div className="appearance-error">
        <p key={saveFailures} role="alert">{tr("未能保存外观。可以重试，或仅在本次使用，刷新后恢复原设置。")}</p>
        <button onClick={acceptDraft}>{tr("仅本次使用")}</button>
      </div>}
      <footer>
        <button onClick={() => preview(defaults)}>{tr("恢复默认")}</button>
        <button onClick={() => dialog.current?.close()}>{tr("取消")}</button>
        <button onClick={save}>{saveFailures > 0 ? tr("重试保存") : tr("应用")}</button>
      </footer>
    </dialog>
  </>;
}
