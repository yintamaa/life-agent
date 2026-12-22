import { tr } from "@life-agent/language/locale";
import { useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import "./inbox.css";

const primary = ["all", "needs", "unread", "mention"] as const;
const more = ["alert", "p2p", "group", "fyi", "noise"] as const;
export type InboxView = typeof primary[number] | typeof more[number];
const labels: Record<InboxView, string> = {
  all: "全部", needs: "需要看", unread: "未读", mention: "@我",
  alert: "线上告警", p2p: "私聊", group: "群聊", fyi: "知悉", noise: "噪音",
};
export function parseView(value: string | null): InboxView {
  return value && Object.prototype.hasOwnProperty.call(labels, value) ? value as InboxView : "all";
}

// A search result or deep link may show a thread without an inbox entry.
// Closing a picture changes the history stack, but not the inbox entry.
export function inboxHistory(stack: Pick<History, "state" | "pushState">) {
  let detail: string | undefined = stack.state?.inboxDetail;
  return {
    push(id: string) {
      if (stack.state?.inboxDetail) return;
      stack.pushState({ ...stack.state, inboxDetail: id }, "");
      detail = id;
    },
    restore(change: (id?: string) => void) {
      const next = stack.state?.inboxDetail;
      if (detail === next) return;
      detail = next;
      change(next);
    },
  };
}

type Totals = Partial<Record<InboxView, number>>;
export function InboxFilters({ value, onChange, counts, sources, selected }: {
  value: InboxView; onChange: (view: InboxView) => void;
  counts: Totals | null; sources: readonly { id: string; counts?: Totals }[]; selected: readonly string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const region = useId();
  const secondary = more.find(key => key === value);
  const total = (key: InboxView) => selected.length
    ? sources.reduce((sum, s) => sum + (selected.includes(s.id) ? s.counts?.[key] ?? 0 : 0), 0)
    : counts?.[key] ?? 0;
  const alerts = total("alert");
  const collapse = () => { setExpanded(false); trigger.current?.focus(); };
  const button = (key: InboxView) => {
    const n = total(key);
    return <button key={key} type="button" className={"inbox-view" + (key === value ? " is-active" : "")}
      aria-pressed={key === value} onClick={() => {
        onChange(key);
        if (expanded && more.some(k => k === key)) collapse();
        else setExpanded(false);
      }}>
      {tr(labels[key])}
      {key !== "all" && n > 0 && <span className="inbox-count" aria-label={n + " " + tr("个聊天")}>{n > 99 ? "99+" : n}</span>}
    </button>;
  };
  return <div className="inbox-filters" role="group" aria-label={tr("聊天筛选")}
    onKeyDown={e => { if (expanded && e.key === "Escape") { e.stopPropagation(); collapse(); } }}>
    <div className="inbox-primary">
      {primary.map(button)}
      <button type="button" ref={trigger} aria-controls={region} aria-expanded={expanded}
        className={"inbox-view inbox-toggle" + (secondary ? " is-active" : "")}
        onClick={() => setExpanded(!expanded)}>
        <span>{secondary ? (secondary === "alert" ? tr("告警") : tr(labels[secondary])) : tr("更多")}<ChevronDown size={13} aria-hidden /></span>
        {alerts > 0 && <span className="inbox-alert" aria-label={alerts + " " + tr("个线上告警")}>{secondary !== "alert" && tr("告警") + " "}{alerts > 99 ? "99+" : alerts}</span>}
      </button>
    </div>
    <div className="inbox-extra" hidden={!expanded} id={region}>{more.map(button)}</div>
  </div>;
}
