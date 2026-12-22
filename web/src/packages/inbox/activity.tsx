import { tr, locale } from "@life-agent/language/locale";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, CheckCheck, RefreshCw, Search } from "lucide-react";
import "./activity.css";

export interface Activity {
  id: string;
  title: string;
  source: string;
  summary?: string;
  preview?: string;
  time: string;
  kind: "approval" | "question" | "plan" | "failed" | "reply" | "running";
  automatic?: boolean;
}
const titles: Record<Activity["kind"], string> = {
  approval: "待审批", question: "待回应", plan: "待确认计划", failed: "执行失败", reply: "有回复", running: "进行中",
};
const needsAction = (row: Activity) => row.kind !== "running" && row.kind !== "reply";
export function orderedActivity(items: readonly Activity[]) {
  const seen = new Set<string>();
  return [...items].sort((left, right) => Number(needsAction(right)) - Number(needsAction(left)) ||
    (Date.parse(right.time) || 0) - (Date.parse(left.time) || 0) || left.id.localeCompare(right.id))
    .filter(row => row.id && !seen.has(row.id) && seen.add(row.id));
}

// Store only opaque row markers for this origin. Never store titles, replies or
// external read receipts. Marking an item seen never dismisses an approval.
const marker = (row: Activity) => JSON.stringify([row.id, row.kind, row.time]);
const key = "life.activity.seen.v1";
function loadSeen(): Set<string> {
  try {
    const entries = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(entries)) return new Set(entries.filter(v => typeof v === "string").slice(-600));
  } catch { /* private browsing or corrupt state */ }
  return new Set();
}
type Filter = "all" | "action" | "new" | "automatic";
export function filterActivity(items: readonly Activity[], filter: Filter, search: string, seen: Set<string>) {
  const needle = search.trim().toLowerCase();
  return items.filter(row => (filter === "all" || (filter === "action" && needsAction(row)) ||
    (filter === "new" && !seen.has(marker(row))) || (filter === "automatic" && row.automatic)) &&
    (!needle || [row.title, row.source, row.summary, row.preview, tr(titles[row.kind])].join(" ").toLowerCase().includes(needle)));
}

export interface ActivityProps {
  items: Activity[];
  state: "ok" | "loading" | "off" | "error";
  onOpen: (id: string) => void;
  onRefresh: () => Promise<void>;
  onCreate: () => void;
}

// The parent owns navigation, read markers and any secondary actions.
export function ActivityContent({ status, title, trailing, summary, source, time }: {
  status: ReactNode; title: ReactNode; trailing?: ReactNode; summary?: string; source: string; time: ReactNode;
}) {
  return <>
    {status}
    <strong>{title}</strong>
    {trailing}
    {summary && <span className="activity-summary">{summary}</span>}
    <span className="activity-source">{source}</span>
    {time}
  </>;
}

export function ActivityInbox({ items, state, onOpen, onRefresh, onCreate }: ActivityProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, search] = useState("");
  const [seen, setSeen] = useState(loadSeen);
  const [limit, setLimit] = useState(40);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const ordered = useMemo(() => orderedActivity(items), [items]);
  const rows = filterActivity(ordered, filter, query, seen);
  const action = ordered.filter(needsAction).length;
  const unread = rows.filter(row => !seen.has(marker(row)));
  function mark(rows: Activity[]) {
    const next = new Set([...Array.from(seen), ...rows.map(marker)].slice(-600));
    setSeen(next);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* retain in memory */ }
  }
  async function refresh() {
    if (busy) return;
    setBusy(true); setFailure(false);
    try { await onRefresh(); } catch { setFailure(true); } finally { setBusy(false); }
  }
  const reset = () => { setFilter("all"); search(""); setLimit(40); };
  const failed = failure || state === "error" || state === "off";
  const filters = [["all", tr("全部")], ["action", tr("待处理") + (action ? " " + action : "")],
    ["new", tr("未读")], ["automatic", tr("自动任务")]] as const;
  return <section className="activity-inbox" aria-label={tr("会话动态")}>
    <div className="activity-controls">
      <div className="activity-search"><Search size={16}/>
        <input type="search" aria-label={tr("搜索会话动态")} placeholder={tr("搜索会话和回复")} value={query}
          onChange={e => { search(e.target.value); setLimit(40); }}/>
      </div>
      <button type="button" className="icon-btn" disabled={busy} onClick={refresh} aria-label={tr("刷新会话动态")}><RefreshCw size={17}/></button>
      <button type="button" className="icon-btn" disabled={!unread.length} onClick={() => mark(unread)}
        aria-label={tr("将本机筛选结果标为已读")} title={tr("将本机筛选结果标为已读")}><CheckCheck size={18}/></button>
    </div>
    <div className="activity-filters" role="group" aria-label={tr("会话动态筛选")}>
      {filters.map(([value, title]) => <button type="button" key={value} aria-pressed={filter === value}
        onClick={() => { setFilter(value); setLimit(40); }}>{title}</button>)}
    </div>
    {failed && <div role="alert" className="notice">{tr("部分会话动态暂时无法更新，已保留上次的结果。")}
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={refresh}>{tr("重试")}</button></div>}
    <div className="activity-list" role="list" aria-label={tr("会话动态")}>
      {rows.slice(0, limit).map(row => {
        const date = new Date(row.time);
        const isNew = !seen.has(marker(row));
        return <div role="listitem" key={row.id}>
          <button className="activity-item" type="button" onClick={() => { mark([row]); onOpen(row.id); }}>
            <ActivityContent
              status={<span className="activity-kind" data-kind={row.kind}>{isNew && <i aria-label={tr("本机未读")}/>}{tr(titles[row.kind])}</span>}
              title={row.title} trailing={<ArrowUpRight size={16}/>} summary={row.summary ? row.preview ?? row.summary : undefined}
              source={(row.automatic ? tr("自动任务 ·") + " " : "") + row.source}
              time={Number.isFinite(+date) && <time dateTime={row.time}>{date.toLocaleString(locale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time>}/>
          </button>
        </div>;
      })}
      {rows.length > limit && <button type="button" className="btn btn-ghost" onClick={() => setLimit(limit + 40)}>{tr("显示更多")}</button>}
      {!rows.length && <div className="activity-empty" role="status">
        {state === "loading" || busy ? tr("正在更新会话动态…") : filter !== "all" || query ? <>
          {query ? tr("没有匹配的动态") : filter === "new" ? tr("本机已全部读完") : tr("当前筛选下没有动态")}
          <button type="button" className="btn btn-ghost" onClick={reset}>{tr("查看全部")}</button>
        </> : !failed && <>{tr("还没有会话动态。新回复、待审批和失败提醒会显示在这里。")}
          <button type="button" className="btn btn-primary" onClick={onCreate}>{tr("新建会话")}</button></>}
      </div>}
    </div>
  </section>;
}
