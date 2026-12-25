import { tr } from "@life-agent/language/locale";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import "./picker.css";

export type Choice = { value: string; label: string; detail?: string; description?: string; title?: string; disabled?: boolean };

type Props = {
  label: string;
  className?: string;
  emptyLabel?: string;
  beforeList?: (clearSearch: () => void) => ReactNode;
  footer?: (close: () => void) => ReactNode;
  value: string;
  choices: Choice[];
  icon: ReactNode;
  optionIcon?: ReactNode;
  align?: "start" | "end";
  onChange: (value: string) => void;
  summary?: string;
  prefix?: string;
  badge?: string;
  accessibleName?: string;
  title?: string;
  disabled?: boolean;
  searchLabel?: string;
  custom?: () => void;
  action?: { label: string; run: () => void };
  link?: { label: string; href: string };
  buttonRef?: RefObject<HTMLButtonElement>;
};

export function filterChoices(choices: Choice[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return choices;
  return choices.filter(choice => {
    const text = (choice.value ? [choice.label, choice.detail, choice.description, choice.title, choice.value].join(" ") : choice.label).toLowerCase();
    return words.every(word => text.includes(word));
  });
}

export function ChoiceMenu(props: Props) {
  const { label, value, choices, icon, summary, prefix, badge, disabled, title, accessibleName } = props;
  const [open, setOpen] = useState(false);
  const local = useRef<HTMLButtonElement>(null);
  const trigger = props.buttonRef ?? local;
  const id = useId();
  const current = choices.find(choice => choice.value === value);
  const text = summary || current?.label || value;
  const name = accessibleName || [label, badge, current?.label || text].filter(Boolean).join("，");
  useEffect(() => {
    if (!open) return;
    if (matchMedia("(pointer: coarse)").matches && !history.state?.modelMenu)
      history.pushState({ ...history.state, modelMenu: id }, "");
    const back = () => setOpen(false);
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      if (history.state?.modelMenu === id) history.back();
    };
  }, [id, open]);
  return <>
    <button type="button" className={["model-trigger", props.className].filter(Boolean).join(" ")} ref={trigger} aria-label={name} title={title || name}
      disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(true)} onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
        }
      }}>
      {icon}<span className="model-value">{prefix && <span className="model-prefix">{prefix}</span>}{text}</span>
      {badge && <span className="model-badge">{badge}</span>}
      <ChevronDown className="model-chevron" size={13} aria-hidden/>
    </button>
    {open && <ChoiceDialog {...props} id={id} anchor={trigger.current!} dismiss={() => setOpen(false)}/>}
  </>;
}

function ChoiceDialog({ id, anchor, dismiss, label, choices, value, onChange, custom, disabled, searchLabel, link, action, beforeList, footer, emptyLabel, className, optionIcon, align }: Props & {
  id: string; anchor: HTMLButtonElement; dismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const activeQuery = searchLabel ? query : "";
  const rows = filterChoices(choices, activeQuery);
  const selected = rows.findIndex(row => row.value === value && !row.disabled);
  const start = selected < 0 || activeQuery.trim() ? rows.findIndex(row => !row.disabled) : selected;
  const options = () => [...ref.current!.querySelectorAll<HTMLButtonElement>('[role="option"]:enabled')];
  useEffect(() => { if (!searchLabel) setQuery(""); }, [searchLabel]);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    const viewport = window.visualViewport;
    function position() {
      const { top, bottom, left, right } = anchor.getBoundingClientRect();
      const height = viewport?.height ?? innerHeight;
      const offset = viewport?.offsetTop ?? 0;
      const sheet = matchMedia("(max-width: 600px)").matches;
      const above = top - offset - 16;
      const below = height + offset - bottom - 16;
      // A refresh can add both search and results to a one-item menu. If
      // its old max-height already clips the list, ResizeObserver won't fire.
      const up = (footer || below < (search.current ? 480 : dialog.scrollHeight + 2)) && above > below;
      const compact = footer && !sheet && Math.max(above, below) < 275;
      dialog.style.maxHeight = `${compact ? height - 16 : sheet ? height * .82 : Math.max(0, up ? above : below)}px`;
      const x = align === "end" ? right - dialog.offsetWidth : left;
      dialog.style.left = `${sheet ? 0 : Math.max(8, Math.min(x, innerWidth - dialog.offsetWidth - 8))}px`;
      dialog.style.top = `${compact ? offset + 8 : sheet ? offset + height - dialog.offsetHeight : up ? top - dialog.offsetHeight - 6 : bottom + 6}px`;
    }
    dialog.showModal();
    position();
    const initial = dialog.querySelector<HTMLButtonElement>('[role="option"][tabindex="0"]');
    const focusSearch = search.current && matchMedia("(pointer: fine)").matches;
    (focusSearch ? search.current : initial)?.focus({ preventScroll: true });
    initial?.scrollIntoView({ block: "nearest" });
    const observer = new ResizeObserver(position);
    observer.observe(dialog);
    window.addEventListener("resize", position);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
      dialog.close();
      anchor.focus({ preventScroll: true });
    };
  }, [anchor, align]);
  useLayoutEffect(() => {
    if (disabled) dismiss();
  }, [disabled]);
  function choose(row: Choice) {
    if (disabled || row.disabled) return;
    dismiss();
    if (row.value !== value) onChange(row.value);
  }
  function navigate(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.target instanceof HTMLSelectElement) return;
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
      return;
    }
    const field = event.target === search.current;
    if (field && event.key === "Enter") {
      event.preventDefault();
      if (start >= 0) choose(rows[start]);
      return;
    }
    if (field && (event.key === "Home" || event.key === "End")) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = options();
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      event.key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
    items[next]?.focus();
  }
  return <dialog ref={ref} id={id} className={["model-menu", custom && "model-catalog", className].filter(Boolean).join(" ")} aria-label={label}
    data-searchable={!!searchLabel}
    onKeyDown={navigate} onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
    }}>
    <header>{label}<button type="button" aria-label={tr("关闭{0}", label)} onClick={dismiss}><X size={16}/></button></header>
    {beforeList?.(() => { setQuery(""); ref.current!.querySelector('[role="listbox"]')!.scrollTop = 0; })}
    {searchLabel && <div className="model-search">
      <Search size={15} aria-hidden/>
      <input ref={search} type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
        autoComplete="off" onChange={event => { setQuery(event.target.value); ref.current!.querySelector('[role="listbox"]')!.scrollTop = 0; }}/>
    </div>}
    {!rows.length && <div role="status">{(!choices.length && emptyLabel) || tr("没有匹配项，试试其他关键词")}</div>}
    <div role="listbox" aria-label={label}>
      {rows.map((row, index) => <button type="button" role="option" key={row.value} tabIndex={index === start ? 0 : -1}
        aria-label={row.detail ? `${row.label} / ${row.detail}` : row.label}
        title={row.title} aria-description={row.description} aria-selected={row.value === value} disabled={row.disabled} onClick={() => choose(row)}>
        {optionIcon}
        <span>{row.label}{row.detail && <small>{row.detail}</small>}{row.description && <small>{row.description}</small>}</span>
        {row.value === value && <Check size={16} strokeWidth={2.4} aria-hidden/>}
      </button>)}
    </div>
    {footer?.(dismiss)}
    {action && <button type="button" className="model-custom" onClick={() => { dismiss(); action.run(); }}>{action.label}</button>}
    {link && <a className="model-custom" href={link.href} onClick={dismiss}>{link.label}</a>}
    {custom && <button type="button" className="model-custom" onClick={() => { dismiss(); custom(); }}>
      {tr("自定义模型 ID")}{value === "@custom" && <Check size={16} aria-hidden/>}
    </button>}
  </dialog>;
}
