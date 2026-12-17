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
  useEffect(() => {
    const element = dialog.current;
    return () => { if (element?.open) apply(saved); };
  }, []);
  function preview(next: Choice) {
    setDraft(next);
    apply(next);
  }
  function save() {
    saved = draft;
    try { localStorage.setItem(key, JSON.stringify(saved)); }
    catch { /* Keep this tab's preference. */ }
    dialog.current?.close();
  }
  return <>
    <button className="appearance-open" aria-label="外观与主题" title="外观与主题" aria-haspopup="dialog"
      onClick={() => { setDraft(saved); dialog.current?.showModal(); }}><Palette size={18}/></button>
    <dialog className="appearance" ref={dialog} aria-label="外观与主题" onClose={() => apply(saved)}
      onKeyDown={e => e.stopPropagation()}>
      <h2>外观与主题</h2>
      <fieldset><legend>明暗</legend>
        <div className="appearance-modes">{modes.map(([id, name, Icon]) =>
          <button key={id} aria-pressed={draft.mode === id} onClick={() => preview({ ...draft, mode: id })}>
            <Icon size={16}/>{name}
          </button>)}</div>
      </fieldset>
      <fieldset><legend>配色</legend>
        <div className="appearance-colors">{colors.map(([id, name, ink, highlight]) =>
          <button key={id} aria-pressed={draft.color === id} onClick={() => preview({ ...draft, color: id })}>
            <span style={{ background: 'linear-gradient(135deg, ' + ink + ' 56%, ' + highlight + ' 56%)' }}>
              {draft.color === id && <Check size={16} strokeWidth={3}/>}
            </span>{name}
          </button>)}</div>
      </fieldset>
      <footer>
        <button onClick={() => preview(defaults)}>恢复默认</button>
        <button onClick={() => dialog.current?.close()}>取消</button>
        <button onClick={save}>应用</button>
      </footer>
    </dialog>
  </>;
}
