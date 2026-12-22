import { Check, ChevronRight, Ellipsis, Eye, EyeOff, Folder, ListTree, Pencil, Pin, PinOff, Plus, Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { dirName, isLiveAgent } from "../lib/agents";
import {
  planRailFocus,
  resolveSearchOrigin,
  type RailFocusTarget,
  type RailMutationKind,
} from "../packages/controls";
import { useStableCursor } from "../packages/controls/useStableCursor";
import { byOrigin, OriginSwitch, originLabels, type OriginFilter } from "../packages/origin";
import { canHide, filters, filterSessions, groupSessions, sessionView, type SessionEntry, type SessionFilter, type SessionGroup } from "../lib/sessionList";
import { RUNTIME_LABEL } from "../lib/task";
import { useNow } from "../lib/useNow";
import { AgentRow } from "./AgentRow";
import type { Sessions } from "./useSessions";

interface ListProps {
  sessions: Sessions;
  selected: string | null;
  open: (id: string) => void;
}

function SessionRow({ sessions, item, selected, open, compact, onMutate }: ListProps & {
  item: SessionEntry;
  compact?: boolean;
  onMutate?: (kind: RailMutationKind, item: SessionEntry) => void;
}) {
  const [actions, setActions] = useState<"menu" | "name" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const runtime = RUNTIME_LABEL[item.runtime] || item.runtime;
  const project = dirName((item.projectRoot || item.path || "").replace(/\\/g, "/"));
  const location = [project, runtime].filter(Boolean).join(" · ");
  const showActivity = isLiveAgent(item.state) || item.state === "failed";
  const meta = [item.meta, item.path].filter(Boolean).join(" · ");
  function close(managedFocus = false) {
    setActions(null);
    if (!managedFocus) trigger.current?.focus({ preventScroll: true });
  }
  return <div className={"session-row" + (compact ? " compact" : "")} data-session-id={item.id}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActions(null); }}
    onMouseDown={e => {
      // Safari does not focus buttons on mouse down. Keep inline actions mounted until click.
      if (e.target instanceof Element) e.target.closest("button")?.focus({ preventScroll: true });
    }}
    onKeyDown={e => {
      if (actions && e.key === "Escape" && !e.nativeEvent.isComposing) {
        e.preventDefault(); e.stopPropagation(); close();
      }
    }}>
    {!compact && item.pinned && <Pin className="session-pinned" size={13} aria-label="已置顶"/>}
    <AgentRow a={{ ...item, meta }} onOpen={open} compact={compact} selected={selected === item.id}
      project={compact && showActivity && sessions.view === "recent" ? project : undefined}
      subtitle={compact && !showActivity ? location : undefined} />
    <button className="session-actions" ref={trigger} title="整理会话" aria-label={"整理会话 " + item.title}
      aria-expanded={!!actions} onClick={() => setActions(actions ? null : "menu")}>
      {actions ? <X size={15}/> : <Ellipsis size={16}/>}
    </button>
    {actions === "menu" && <div className="session-controls">
      {item.hidden ? <button onClick={() => { sessions.update(item.id, { hiddenAt: undefined }); close(); }}><Eye size={13}/>恢复显示</button> : <>
        <button onClick={() => {
          const kind: RailMutationKind = item.pinned ? "unpin" : "pin";
          onMutate?.(kind, item);
          sessions.update(item.id, { pinned: !item.pinned });
          close(!!onMutate);
        }}>
          {item.pinned ? <><PinOff size={13}/>取消置顶</> : <><Pin size={13}/>置顶</>}
        </button>
        <button onClick={() => setActions("name")}><Pencil size={13}/>改名</button>
        {canHide(item) && <button title="在此浏览器隐藏，有新活动时重新显示"
          onClick={() => {
            onMutate?.("hide", item);
            sessions.update(item.id, { hiddenAt: item.updatedAt, pinned: false });
            close(!!onMutate);
          }}>
          <EyeOff size={13}/>隐藏</button>}
      </>}
    </div>}
    {actions === "name" && <form className="session-controls" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("alias")).trim();
      sessions.update(item.id, { alias: value === item.original ? undefined : value || undefined });
      close();
    }}>
      <input autoFocus name="alias" aria-label="会话别名" defaultValue={item.title} placeholder="清空恢复原标题"
        onFocus={e => e.target.select()} maxLength={100} />
      <button aria-label="保存别名"><Check size={16}/></button>
      <small>仅此浏览器 · 清空恢复原标题</small>
    </form>}
  </div>;
}

function RailGroup({ pageSize, group, first, focusTargetId, onGroupMutate, ...props }: ListProps & {
  pageSize: number;
  group: SessionGroup;
  first: boolean;
  focusTargetId?: string;
  onGroupMutate?: (kind: RailMutationKind, item: SessionEntry, groupKey: string, visibleIds: string[]) => void;
}) {
  const { items, key, name, detail } = group;
  const live = items.filter(a => isLiveAgent(a.state)).length;
  const needs = items.filter(a => a.state === "needs").length;
  const index = items.findIndex(a => a.id === props.selected);
  const focusIndex = focusTargetId ? items.findIndex(a => a.id === focusTargetId) : -1;
  const [collapsed, fold] = useState<boolean>();
  const folded = focusIndex >= 0 ? false : (collapsed ?? (key === "history" || (!!detail && !live && !first)));
  const [limit, setLimit] = useState(pageSize);
  const active = key !== "history" && index >= 0 ? props.selected : null;
  useEffect(() => {
    if (active) fold(false);
  }, [active]);
  useLayoutEffect(() => {
    if (focusIndex >= 0) fold(false);
  }, [focusIndex]);
  const visible = items.slice(0, limit);
  // Opening an older result must not mount hundreds of rows to reach it.
  if (index >= limit) visible.push(items[index]);
  if (focusIndex >= limit && focusIndex !== index) visible.push(items[focusIndex]);
  const visibleIds = visible.map(a => a.id);
  const Icon = key === "pins" ? Pin : key.startsWith("team:") ? ListTree : detail ? Folder : null;
  return <section className={key === "history" ? "session-history" : ""}>
    <button className="rail-agents-title" data-group-key={key} aria-expanded={!folded} title={detail} onClick={() => {
      fold(!folded); setLimit(pageSize);
    }}>
      <ChevronRight size={13} className={"nav-chev" + (folded ? "" : " is-open")} aria-hidden />
      {Icon && <Icon size={13}/>}<span className={"session-label" + (Icon === Folder ? " directory" : "")}><bdi>{name}</bdi></span>
      <span className={"nav-group-hint" + (needs ? " waiting" : "")}>
        {needs ? needs + " 等你" : live ? live + " 活跃" : items.length}
      </span>
    </button>
    {!folded && <div className="rail-agents-list">
      {visible.map(item => <SessionRow key={item.id} {...props} item={item} compact
        onMutate={onGroupMutate ? (kind, target) => onGroupMutate(kind, target, key, visibleIds) : undefined} />)}
      {(items.length > visible.length || limit > pageSize) && <div className="session-more">
        {items.length > visible.length && <button className="rail-agents-more" onClick={() => setLimit(limit + pageSize)}>
          更多 · 剩 {items.length - visible.length} 条</button>}
        {limit > pageSize && <button className="rail-agents-more" onClick={() => setLimit(pageSize)}>收起到 {pageSize} 条</button>}
      </div>}
    </div>}
  </section>;
}

export function SessionRail({ pageSize, search, onNewSession, ...props }: ListProps & { pageSize: number; onNewSession: () => void; search: (filter: SessionFilter) => void }) {
  const { view, setView, entries, temporary } = props.sessions;
  const now = useNow(view === "recent", 60000);
  const groups = useMemo(() => groupSessions(entries, view, false, now), [entries, view, now]);
  const rail = useRef<HTMLElement>(null);
  const searchBtn = useRef<HTMLButtonElement>(null);
  const [pendingFocus, setPendingFocus] = useState<RailFocusTarget | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const selectedGroup = groups.find(g => g.items.some(a => a.id === props.selected))?.key;
  useEffect(() => {
    if (!selectedGroup) return;
    const id = requestAnimationFrame(() => rail.current?.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(id);
  }, [props.selected, selectedGroup, view]);
  useLayoutEffect(() => {
    if (!pendingFocus || !rail.current) return;
    let target: HTMLElement | null = null;
    if (pendingFocus.kind === "action" || pendingFocus.kind === "row") {
      const row = Array.from(rail.current.querySelectorAll<HTMLElement>("[data-session-id]"))
        .find(el => el.dataset.sessionId === pendingFocus.id);
      target = row?.querySelector<HTMLElement>(pendingFocus.kind === "action" ? ".session-actions" : ".agent-row") ?? null;
    } else if (pendingFocus.kind === "group") {
      target = Array.from(rail.current.querySelectorAll<HTMLElement>("[data-group-key]"))
        .find(el => el.dataset.groupKey === pendingFocus.key) ?? null;
    }
    if (!target) target = searchBtn.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
    setPendingFocus(null);
  }, [pendingFocus, groups]);
  function handleGroupMutate(kind: RailMutationKind, item: SessionEntry, groupKey: string, visibleIds: string[]) {
    const snapshots = groups.map(g => ({
      key: g.key,
      visibleIds: g.key === groupKey ? visibleIds : g.items.slice(0, pageSize).map(a => a.id),
    }));
    setPendingFocus(planRailFocus(snapshots, { kind, id: item.id, groupKey }));
    setAnnouncement(
      kind === "pin" ? `已置顶「${item.title}」`
        : kind === "unpin" ? `已取消置顶「${item.title}」`
        : `已隐藏「${item.title}」，可在已隐藏会话中恢复`,
    );
  }
  const focusTargetId = pendingFocus && (pendingFocus.kind === "action" || pendingFocus.kind === "row")
    ? pendingFocus.id
    : undefined;
  return <section ref={rail} className="rail-agents" aria-label="Agent 会话">
    <button aria-label="新建会话" className="rail-create" onClick={onNewSession}><Plus size={17}/>新建会话</button>
    <div className="session-tools">
      <button ref={searchBtn} title="搜索与整理会话" onClick={() => search("最近")}><Search size={14}/>查找会话</button>
      <select className="session-view" aria-label="会话排列方式" value={view}
        title="按会话更新时间或所属项目浏览" onChange={e => setView(sessionView(e.target.value))}>
        <option value="recent">最近活动</option>
        <option value="projects">按项目</option>
      </select>

    </div>
    <OriginSwitch label="会话来源" value={props.sessions.origin} onChange={props.sessions.setOrigin} />
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    {!entries.length && <small className="muted">{props.sessions.origin === "all" ? "暂无会话" : `暂无${originLabels[props.sessions.origin]}的会话`}</small>}
    {temporary && <small>偏好仅在本标签页生效</small>}
    {groups.map((group, i) => <RailGroup pageSize={pageSize} key={pageSize + props.sessions.origin + view + group.key} first={i === 0} group={group}
      focusTargetId={focusTargetId} onGroupMutate={handleGroupMutate} {...props} />)}
    {entries.some(a => a.hidden) && <button className="rail-agents-more" onClick={() => search("已隐藏")}>管理已隐藏会话</button>}
  </section>;
}

export function SessionPicker({ initial, originOverride, sourceLabel, ...props }: ListProps & {
  initial: SessionFilter;
  originOverride?: OriginFilter;
  sourceLabel?: string;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(initial);
  const [localOrigin, setLocalOrigin] = useState<OriginFilter | undefined>(originOverride);
  const targetLabel = useId();
  const scrollRequested = useRef(false);
  const [limit, setLimit] = useState(30);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState<Pick<SessionGroup, "key" | "name">>();
  const { view } = props.sessions;
  const originState = resolveSearchOrigin(props.sessions.origin, originOverride, localOrigin);
  const entries = useMemo(
    () => (originState.effectiveOrigin === props.sessions.origin
      ? props.sessions.entries
      : byOrigin(props.sessions.allEntries, originState.effectiveOrigin)),
    [originState.effectiveOrigin, props.sessions.origin, props.sessions.entries, props.sessions.allEntries],
  );
  const now = useNow(view === "recent", 60000);
  const groups = useMemo(() => groupSessions(filterSessions(entries, filter, ""), "projects", true), [entries, filter]);
  const selectedGroup = groups.find(g => g.key === scope?.key);
  // Keep an empty scope when changing filters instead of showing unrelated projects.
  const headings = new Map<string, string>();
  const filtered = filterSessions(scope ? selectedGroup?.items ?? [] : entries, filter, query);
  const matches = filter === "最近" && (view === "recent" || !scope)
    ? groupSessions(filtered, view, true, now).flatMap(group => {
        headings.set(group.items[0].id, group.name);
        return group.items;
      })
    : filtered;
  const cursor = useStableCursor(matches);
  const current = cursor.index;
  const target = matches[current];
  function locate() {
    input.current?.focus({ preventScroll: true });
    scrollRequested.current = true;
    setLimit((Math.floor(current / 30) + 1) * 30);
  }
  function reset() {
    cursor.reset(); setLimit(30);
    if (list.current) list.current.scrollTop = 0;
  }
  // Background updates must not pull the list away from a touch reader.
  useLayoutEffect(() => {
    if (!scrollRequested.current) return;
    scrollRequested.current = false;
    if (current < 0 || current >= limit) return;
    list.current?.children[current]?.scrollIntoView({ block: "nearest" });
  });
  return <>
    <div className="modal-input">
      {groups.length > 1 || scope ? <select className="session-view" aria-label="按分组查找" value={scope?.key ?? ""}
        onChange={e => {
          const group = groups.find(g => g.key === e.target.value);
          setScope(group && { key: group.key, name: group.name });
          reset(); input.current?.focus();
        }}>
        <option value="">所有项目</option>
        {scope && !selectedGroup && <option value={scope.key}>{scope.name}</option>}
        {groups.map(g => <option key={g.key} value={g.key}>{g.name}</option>)}
      </select> : <Search size={16} className="muted"/>}
      <input autoFocus ref={input} type="search" aria-label="查找会话" aria-describedby={targetLabel} placeholder="搜索标题、项目、路径或 Agent"
        value={query} onChange={e => { setQuery(e.target.value); reset(); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat && target) props.open(target.id);
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!matches.length) return;
            // Reveal a displaced selection before navigating its new neighbours.
            if (current >= limit) return locate();
            const next = current < 0 ? 0
              : Math.max(0, Math.min(current + (e.key === "ArrowDown" ? 1 : -1), matches.length - 1));
            if (next >= limit) setLimit(limit + 30);
            if (next === current) {
              list.current?.children[current]?.scrollIntoView({ block: "nearest" });
              return;
            }
            scrollRequested.current = true;
            cursor.select(matches[next].id);
          }
        }}/>
    </div>
    <div className="session-filters">
      <OriginSwitch label="搜索来源" value={originState.effectiveOrigin} onChange={next => {
        if (originState.scoped) setLocalOrigin(next);
        else props.sessions.setOrigin(next);
        setScope(undefined); reset(); input.current?.focus();
      }} />
      {originState.diverged && <div className="session-scope-note" role="status">
        <span>仅本次搜索按「{originLabels[originState.effectiveOrigin]}」查看{sourceLabel ? `（${sourceLabel}）` : ""} · 侧栏仍为「{originLabels[props.sessions.origin]}」</span>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => {
          setLocalOrigin(props.sessions.origin); setScope(undefined); reset(); input.current?.focus();
        }}>切回「{originLabels[props.sessions.origin]}」</button>
      </div>}
      {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => {
        setFilter(f); reset(); input.current?.focus();
      }}>{f}</button>)}
    </div>
    <div className="session-target" id={targetLabel}>
      {target && <>
        {current < limit && <span>回车打开</span>}
        <strong title={target.title}>{target.title}</strong>
        <span>{current + 1} / {matches.length}</span>
        {current >= limit && <>
          <button type="button" className="btn" key={"locate:" + target.id}
            aria-label={"定位 " + target.title} onClick={locate}>定位</button>
          <button type="button" className="btn" key={"open:" + target.id}
            aria-label={"打开 " + target.title} onClick={() => props.open(target.id)}>打开</button>
        </>}
      </>}
      <span role="status">{!target && (cursor.lost
        ? matches.length ? "原会话已移出结果，请按 ↓ 或点选会话" : "原会话已移出结果，请调整搜索条件"
        : "没有可选会话")}</span>
    </div>
    {props.sessions.temporary && <small>偏好仅在本标签页生效</small>}
    <div className="modal-results session-results" ref={list}>
      {matches.slice(0, limit).map((item, i) => <div key={item.id} className={current === i ? "is-cursor" : ""}>
        {headings.has(item.id) && <h3 className="session-result-group">{headings.get(item.id)}</h3>}
        <SessionRow {...props} item={item} />
      </div>)}
      {!matches.length && <div className="modal-hint">{query ? "没有匹配的会话" : "暂无相关会话"}</div>}
      {matches.length > limit && <button className="ask-more" onClick={() => setLimit(limit + 30)}>再显示 {Math.min(30, matches.length - limit)} 条</button>}
    </div>
  </>;
}
