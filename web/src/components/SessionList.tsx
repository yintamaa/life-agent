import { deskPreview } from "../lib/deskPreview";
import { useHasDraft } from "../lib/useSessionDraft";
import { newDraftKey } from "../lib/useTaskDraft";
import { Check, ChevronRight, Ellipsis, Eye, EyeOff, Pencil, Pin, PinOff, Plus, Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AGENT_STATE, dirName, isLiveAgent, outsideKey, parseOutsideKey } from "../lib/agents";
import { relTime } from "../lib/time";
import { api } from "../api";
import { useStableCursor } from "../packages/controls/useStableCursor";
import { QueryFeedback, useQueryRecovery } from "../packages/controls";
import { byOrigin, OriginSwitch, originLabels, sessionBranches } from "../packages/origin";
import { SessionDisplay } from "../packages/preferences";
import { ProjectTabs, projectShortcuts, type ProjectChoice } from "../packages/project-tabs";
import { DialogueSearch, type DialoguePosition, type DialogueRequest } from "../packages/session-search";
import { canHide, filters, filterSessions, groupSessions, sessionProjects, type SessionEntry, type SessionFilter, type SessionGroup } from "../lib/sessionList";
import { RUNTIME_LABEL } from "../lib/task";
import { useNow } from "../lib/useNow";
import { AgentRow } from "./AgentRow";
import { StatusMark } from "./StatusMark";
import type { Sessions } from "./useSessions";

interface ListProps {
  sessions: Sessions;
  selected: string | null;
  open: (id: string) => void;
}

function SessionRow({ sessions, item, selected, open, compact }: ListProps & { item: SessionEntry; compact?: boolean }) {
  const [actions, setActions] = useState<"menu" | "name" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useLayoutEffect(() => {
    const anchor = trigger.current;
    const box = panel.current;
    if (!actions || !anchor || !box) return;
    box.popover = "manual";
    box.showPopover?.();
    function place() {
      if (!anchor || !box) return;
      const rect = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? window.innerWidth);
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const height = box.offsetHeight;
      const above = bottom - rect.bottom < height + 12 && rect.top - top > bottom - rect.bottom;
      box.style.left = `${Math.max(left + 8, Math.min(rect.right, right - 8) - box.offsetWidth)}px`;
      box.style.top = `${Math.max(top + 8, Math.min(above ? rect.top - height - 4 : rect.bottom + 4, bottom - height - 8))}px`;
    }
    place();
    box.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!box.contains(target) && !anchor.contains(target)) setActions(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
      box.hidePopover?.();
    };
  }, [actions]);
  const runtime = RUNTIME_LABEL[item.runtime] || item.runtime;
  const project = dirName((item.projectRoot || item.workspace || item.path || "").replace(/\\/g, "/"));
  const location = [project, runtime].filter(Boolean).join(" · ");
  const showActivity = isLiveAgent(item.state) || item.state === "failed";
  const meta = [...new Set([...(item.meta?.split(" · ") ?? []), item.path].filter(Boolean))].join(" · ");
  function close() {
    setActions(null);
    trigger.current?.focus({ preventScroll: true });
  }
  return <div className={"session-row" + (compact ? " compact" : "") + (sessions.display.value.compactSessions ? " dense" : "")}
    onKeyDown={e => {
      if (actions && e.key === "Escape" && !e.nativeEvent.isComposing) {
        e.preventDefault(); e.stopPropagation(); close();
      }
    }}>
    {!compact && item.pinned && <Pin className="session-pinned" size={13} aria-label="已置顶"/>}
    <AgentRow a={{ ...item, meta }} onOpen={open} compact={compact} selected={selected === item.id}
      project={compact && showActivity ? (deskPreview ? location || item.meta : project) : undefined}
      subtitle={compact && !showActivity ? location : undefined} />
    <button className="session-actions" ref={trigger} title="整理会话" aria-label={"整理会话 " + item.title}
      aria-haspopup="menu" aria-controls={actions ? panelId : undefined}
      aria-expanded={!!actions} onClick={() => setActions(actions ? null : "menu")}>
      <Ellipsis size={16}/>
    </button>
    {actions && <div ref={panel} id={panelId} className="session-controls"
      role={actions === "menu" ? "menu" : "dialog"} aria-label={actions === "menu" ? "整理会话" : "重命名会话"}
      onKeyDown={event => {
        if (actions !== "menu") return;
        if (event.key === "Tab") {
          close();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }}>
    {actions === "menu" ? <>
      {item.hidden ? <button role="menuitem" tabIndex={-1} onClick={() => { sessions.update(item.id, { hiddenAt: undefined }); close(); }}><Eye size={15}/>恢复显示</button> : <>
        <button role="menuitem" tabIndex={-1} onClick={() => { sessions.update(item.id, { pinned: !item.pinned }); close(); }}>
          {item.pinned ? <><PinOff size={15}/>取消置顶</> : <><Pin size={15}/>置顶</>}
        </button>
        <button role="menuitem" tabIndex={-1} onClick={() => setActions("name")}><Pencil size={15}/>重命名</button>
        {canHide(item) && <button role="menuitem" tabIndex={-1} title="在此浏览器隐藏，有新活动时重新显示"
          onClick={() => { sessions.update(item.id, { hiddenAt: item.updatedAt, pinned: false }); close(); }}>
          <EyeOff size={15}/>隐藏</button>}
      </>}
    </> : <form onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("alias")).trim();
      sessions.update(item.id, { alias: value === item.original ? undefined : value || undefined });
      close();
    }}>
      <input name="alias" aria-label="会话别名" defaultValue={item.title} placeholder="清空恢复原标题"
        onFocus={e => e.target.select()} maxLength={100} />
      <button type="button" title="取消" aria-label="取消改名" onClick={close}><X size={16}/></button>
      <button type="submit" title="保存" aria-label="保存别名"><Check size={16}/></button>
      <small>仅此浏览器 · 清空恢复原标题</small>
    </form>}
    </div>}
  </div>;
}

type Branches = ReturnType<typeof sessionBranches<SessionEntry>>;

function nativeChildren(item: SessionEntry, nested: SessionEntry[]) {
  return [item, ...nested].flatMap(parent => (parent.subagents ?? []).map(child => ({
    ...child, key: JSON.stringify([parent.node, child.id]),
  })));
}

function SessionBranch({ item, nested = [], compact, expanded, toggle, ...props }: ListProps & {
  item: SessionEntry; nested?: SessionEntry[]; compact?: boolean; expanded: boolean; toggle: () => void;
}) {
  const id = useId();
  const native = nativeChildren(item, nested);
  const children = [...nested, ...native];
  const needs = children.filter(row => row.state === "needs").length;
  const running = children.filter(row => row.state === "working" || row.state === "queued").length;
  const failed = children.filter(row => row.state === "failed").length;
  return <>
    <SessionRow {...props} item={item} compact={compact}/>
    {children.length > 0 && <>
      <button type="button" className="session-branch" aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={toggle}>
        <ChevronRight size={13} className={"nav-chev" + (expanded ? " is-open" : "")} aria-hidden/>
        {children.length} 个子代理
        {needs > 0 && <strong>{needs} 等你</strong>}
        {failed > 0 && <span className="error">{failed} 失败</span>}
        {running > 0 && <span>{running} 进行中</span>}
      </button>
      {expanded && <div id={id} className="session-children" role="group" aria-label={item.title + " 的子代理"}>
        {nested.map(child => <SessionRow key={child.id} {...props} item={child} compact={compact}/>)}
        {native.map(child => <details key={child.key} className="native-child">
          <summary><StatusMark state={child.state}/><b>{child.title}</b><span>{AGENT_STATE[child.state].label}</span></summary>
          <small>原窗口 · 只读 · {relTime(child.updated_at)}</small>
          {child.state === "needs" && <p>请到主会话的原窗口确认</p>}
          <p>{child.last_text || "暂无可显示的回复"}</p>
        </details>)}
      </div>}
    </>}
  </>;
}

function useExpanded(initial: string[] = []) {
  const [expanded, setExpanded] = useState(initial);
  const toggle = (id: string) => setExpanded(ids => ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id]);
  return { expanded, toggle, setExpanded };
}

type GroupPosition = { collapsed?: boolean; limit: number; expanded: string[]; selected: string | null };
type RailPosition = { top: number; groups: Map<string, GroupPosition> };

function RailGroup({ pageSize, group, first, branches, position, ...props }: ListProps & {
  pageSize: number; group: SessionGroup; first: boolean; branches: Branches; position: RailPosition;
}) {
  const { items, key, name, detail } = group;
  const members = items.flatMap(item => {
    const nested = branches.children.get(item.id) ?? [];
    return [item, ...nested, ...nativeChildren(item, nested)];
  });
  const live = members.filter(a => isLiveAgent(a.state)).length;
  const needs = members.filter(a => a.state === "needs").length;
  const owner = props.selected ? branches.owners.get(props.selected) : undefined;
  const index = items.findIndex(a => a.id === (owner ?? props.selected));
  const saved = position.groups.get(key);
  const { expanded, toggle, setExpanded } = useExpanded(saved?.expanded);
  const [collapsed, fold] = useState(saved?.collapsed);
  const defaultFolded = key !== "date:今天" && key !== "pins" &&
    !(first && key !== "history" && (key !== "date:更早" || props.sessions.projects.value));
  const folded = collapsed ?? defaultFolded;
  const [limit, setLimit] = useState(saved?.limit ?? pageSize);
  const active = key !== "history" && index >= 0 ? props.selected : null;
  useLayoutEffect(() => {
    if (active && position.groups.get(key)?.selected !== active) {
      fold(false);
      if (owner) setExpanded(ids => ids.includes(owner) ? ids : [...ids, owner]);
    }
    position.groups.set(key, { collapsed, limit, expanded, selected: active });
  }, [position, key, active, owner, collapsed, limit, expanded, setExpanded]);
  const visible = items.slice(0, limit);
  // Opening an older result must not mount hundreds of rows to reach it.
  if (index >= limit) visible.push(items[index]);
  return <section className={key === "history" ? "session-history" : ""}>
    <button className="rail-agents-title" aria-expanded={!folded} title={detail} onClick={() => {
      fold(!folded); setLimit(pageSize);
    }}>
      <ChevronRight size={13} className={"nav-chev" + (folded ? "" : " is-open")} aria-hidden />
      {key === "pins" && <Pin size={13}/>}<span className="session-label"><bdi>{name}</bdi></span>
      <span className={"nav-group-hint" + (needs ? " waiting" : "")}>
        {needs ? needs + " 等你" : live ? live + " 活跃" : items.length}
      </span>
    </button>
    {!folded && <div className="rail-agents-list">
      {visible.map(item => <SessionBranch key={item.id} {...props} item={item} compact nested={branches.children.get(item.id)}
        expanded={expanded.includes(item.id)} toggle={() => toggle(item.id)}/>)}
      {(items.length > visible.length || limit > pageSize) && <div className="session-more">
        {items.length > visible.length && <button className="rail-agents-more" onClick={() => setLimit(limit + pageSize)}>
          更多 · 剩 {items.length - visible.length} 条</button>}
        {limit > pageSize && <button className="rail-agents-more" onClick={() => setLimit(pageSize)}>收起到 {pageSize} 条</button>}
      </div>}
    </div>}
  </section>;
}

function SessionEmpty({ sessions, clearProject, showAll, filtered, history }: {
  sessions: Sessions; clearProject: () => void; showAll: () => void; filtered?: boolean; history?: boolean;
}) {
  const { origin, projects } = sessions;
  const project = !history && projects.value;
  return <div className="session-empty">
    <span role="status">{project ? `${project.name} · ` : ""}
      {filtered ? "没有匹配的会话" : origin === "all" ? "暂无会话" : `暂无${originLabels[origin]}的会话`}</span>
    {project && <button type="button" onClick={clearProject}>查看全部项目</button>}
    {origin !== "all" && <button type="button" onClick={showAll}>查看全部来源</button>}
  </div>;
}

export function SessionRail({ search, onNewSession, ...props }: ListProps & { onNewSession: () => void; search: (filter: SessionFilter) => void }) {
  const hasDraft = useHasDraft(newDraftKey());
  const { projects, entries, projectEntries, temporary, display, origin, setOrigin } = props.sessions;
  const pageSize = display.value.groupSize;
  const now = useNow(true, 60000);
  const branches = useMemo(() => {
    if (!projects.value) return sessionBranches(entries, projectEntries);
    const history = byOrigin(props.sessions.allEntries, origin).filter(item => item.state === "stopped");
    return sessionBranches([...entries.filter(item => item.state !== "stopped"), ...history], projectEntries);
  }, [entries, projectEntries, projects.value, props.sessions.allEntries, origin]);
  const groups = useMemo(() => groupSessions(branches.roots, "recent", false, now), [branches, now]);
  const rail = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, RailPosition>());
  const key = JSON.stringify([projects.value?.key, origin, pageSize]);
  const position = useMemo(() => positions.current.get(key) ?? { top: 0, groups: new Map<string, GroupPosition>() }, [key]);
  useLayoutEffect(() => {
    positions.current.set(key, position);
    if (rail.current) rail.current.scrollTop = position.top;
  }, [key, position]);
  const selected = props.selected && (branches.owners.get(props.selected) ?? props.selected);
  const selectedGroup = groups.find(g => g.items.some(a => a.id === selected))?.key;
  const lastKey = useRef(key);
  useEffect(() => {
    const changed = lastKey.current !== key;
    lastKey.current = key;
    if (!selectedGroup || changed) return;
    const id = requestAnimationFrame(() => rail.current?.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(id);
  }, [props.selected, selectedGroup, key]);
  return <section className="rail-agents" aria-label="Agent 会话">
    <button aria-label={hasDraft ? "继续草稿" : "新建会话"} className="rail-create" onClick={onNewSession}><Plus size={17}/>{hasDraft ? "继续草稿" : "新建会话"}</button>
    <div className="session-tools">
      <button title="搜索与整理会话" onClick={() => search("最近")}><Search size={14}/>查找会话</button>
      <select className="session-view" aria-label="会话来源" value={origin}
        onChange={event => setOrigin(event.target.value as typeof origin)}>
        {Object.entries(originLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <SessionDisplay {...display}/>
    </div>
    <ProjectTabs {...projects}/>
    {temporary && <small>偏好仅在本标签页生效</small>}
    <div className="rail-session-list" ref={rail} onScroll={event => { position.top = event.currentTarget.scrollTop; }}>
      {(!groups.length || (projects.value && groups[0].key === "history")) &&
        <SessionEmpty sessions={props.sessions} clearProject={() => projects.onChange(undefined)} showAll={() => setOrigin("all")}/>}
      {groups.map((group, index) => <RailGroup pageSize={pageSize} key={key + group.key} first={index === 0} position={position}
        group={group} branches={branches} {...props} />)}
      {entries.some(item => item.hidden) && <button className="rail-agents-more" onClick={() => search("已隐藏")}>管理已隐藏会话</button>}
    </div>
  </section>;
}

const readDialogue = (key: string, signal: AbortSignal) => api.searchDialogue(JSON.parse(key), signal);

function useDialogueResults(request: DialogueRequest | null) {
  const result = useQueryRecovery(request ? JSON.stringify(request) : null, readDialogue, request?.node ? 0 : 250, () => 0);
  return { ...result, feedback: <QueryFeedback query={result} label="对话正文"/> };
}

interface PickerPage {
  limit: number;
  top: number;
  expanded?: string[];
  target?: string;
}

export interface PickerPosition extends PickerPage {
  query: string;
  filter: SessionFilter;
  scope?: ProjectChoice;
  pages?: Map<string, PickerPage>;
  dialogue?: DialoguePosition;
}

export function SessionPicker({ initial, browseByTouch, position, remember, openMatch, ...props }: ListProps & {
  initial: SessionFilter;
  browseByTouch: boolean;
  position?: PickerPosition;
  remember: (value: PickerPosition) => void;
  openMatch: (id: string, seq: number) => void;
}) {
  const [query, setQuery] = useState(position?.query ?? "");
  const [dialogue, showDialogue] = useState(!!position?.dialogue);
  const [filter, setFilter] = useState(position?.filter ?? initial);
  const targetLabel = useId();
  const scrollRequested = useRef(false);
  const { entries, allEntries, projectEntries, projects, display } = props.sessions;
  const pageSize = display.value.groupSize;
  const [limit, setLimit] = useState(position?.limit ?? pageSize);
  const { expanded, toggle, setExpanded } = useExpanded(position?.expanded);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pages = useRef(position?.pages ?? new Map<string, PickerPage>());
  const restoreTop = useRef<number>();
  const { value: scope, onChange: setScope } = projects;
  const hiddenProjects = useMemo(() => filter === "已隐藏" ? sessionProjects(allEntries, true).choices : undefined, [filter, allEntries]);
  useLayoutEffect(() => {
    if (position) setScope(position.scope);
  }, [position, setScope]);
  useLayoutEffect(() => {
    if (list.current && restoreTop.current !== undefined) {
      list.current.scrollTop = restoreTop.current;
      restoreTop.current = undefined;
    }
  }, [scope?.key]);
  // Wait for showModal before restoring the list's scroll range.
  useEffect(() => {
    if (!position?.top) return;
    const frame = requestAnimationFrame(() => { if (list.current) list.current.scrollTop = position.top; });
    return () => cancelAnimationFrame(frame);
  }, [position]);
  function open(id: string) {
    remember({ query, filter, scope, limit, expanded, pages: pages.current, top: list.current?.scrollTop ?? 0 });
    props.open(id);
  }
  const now = useNow(filter === "最近", 60000);
  const headings = new Map<string, string>();
  const history = filter === "历史";
  const filtered = filterSessions(history ? byOrigin(allEntries, props.sessions.origin) : entries, filter, query);
  const branches = sessionBranches(filtered, filter === "最近" && !query.trim() ? projectEntries : []);
  const matches = filter === "最近"
    ? groupSessions(branches.roots, "recent", true, now).flatMap(group => {
        headings.set(group.items[0].id, group.name);
        return group.items;
      })
    : branches.roots;
  const cursor = useStableCursor(matches);
  const current = cursor.index;
  const target = matches[current];
  function locate() {
    input.current?.focus({ preventScroll: true });
    scrollRequested.current = true;
    setLimit((Math.floor(current / pageSize) + 1) * pageSize);
  }
  function reset() {
    pages.current.clear();
    cursor.reset(); setLimit(pageSize);
    if (list.current) list.current.scrollTop = 0;
  }
  function switchProject(next?: ProjectChoice) {
    if (next?.key === scope?.key) return;
    pages.current.set(scope?.key ?? "", { limit, expanded, top: list.current?.scrollTop ?? 0, target: target?.id });
    const saved = pages.current.get(next?.key ?? "");
    scrollRequested.current = false;
    restoreTop.current = saved?.top ?? 0;
    if (saved?.target) cursor.select(saved.target);
    else cursor.reset();
    setLimit(saved?.limit ?? pageSize);
    setExpanded(saved?.expanded ?? []);
    setScope(next);
    if (!browseByTouch) input.current?.focus({ preventScroll: true });
  }
  function switchOrigin(next: Sessions["origin"]) {
    props.sessions.setOrigin(next);
    reset();
    if (!browseByTouch) input.current?.focus({ preventScroll: true });
  }
  // Background updates must not pull the list away from a touch reader.
  useLayoutEffect(() => {
    if (!scrollRequested.current) return;
    scrollRequested.current = false;
    if (current < 0 || current >= limit) return;
    list.current?.children[current]?.scrollIntoView({ block: "nearest" });
  });
  if (dialogue) return <DialogueSearch term={query} change={value => { setQuery(value); reset(); }}
    useResults={useDialogueResults} touch={browseByTouch} position={position?.dialogue}
    nodes={[...new Set(allEntries.filter(item => parseOutsideKey(item.id)).map(item => item.node))]}
    title={(hit, node) => props.sessions.alias(node ? outsideKey({ node, id: hit.id }) : hit.id) || hit.title}
    back={() => { showDialogue(false); reset(); }} open={(hit, dialogue) => {
      remember({ query, filter, scope, limit, expanded, pages: pages.current, top: 0, dialogue });
      openMatch(dialogue.node ? outsideKey({ node: dialogue.node, id: hit.id }) : hit.id, hit.seq);
    }}/>;
  return <>
    <div className="modal-input">
      <Search size={16} className="muted"/>
      <input autoFocus={!browseByTouch} ref={input} type="search" aria-label="查找会话" aria-describedby={targetLabel} placeholder={browseByTouch ? "搜索会话" : "搜索标题、项目、路径或 Agent"}
        value={query} onChange={e => { setQuery(e.target.value); reset(); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (target) open(target.id);
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!matches.length) return;
            // Reveal a displaced selection before navigating its new neighbours.
            if (current >= limit) return locate();
            const next = current < 0 ? 0
              : Math.max(0, Math.min(current + (e.key === "ArrowDown" ? 1 : -1), matches.length - 1));
            if (next >= limit) setLimit(limit + pageSize);
            if (next === current) {
              list.current?.children[current]?.scrollIntoView({ block: "nearest" });
              return;
            }
            scrollRequested.current = true;
            cursor.select(matches[next].id);
          }
        }}/>
      <SessionDisplay {...display} picker onChange={next => {
        display.onChange(next);
        if (next.groupSize !== pageSize) {
          pages.current.clear();
          setLimit(next.groupSize);
          if (list.current) list.current.scrollTop = 0;
        }
      }}/>
    </div>
    <div className="session-filters">
      <div className="session-origin-filter">
        <OriginSwitch label="搜索来源" value={props.sessions.origin} onChange={switchOrigin} />
        <button type="button" className="dialogue-trigger" title="按电脑搜索正文，范围独立于项目筛选" onClick={() => showDialogue(true)}><Search size={14}/>搜正文</button>
      </div>
      {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => {
        setFilter(f); reset(); if (!browseByTouch) input.current?.focus();
      }}>{f}</button>)}
    </div>
    {!history && <ProjectTabs choices={hiddenProjects ?? projects.choices} value={scope}
      tabs={hiddenProjects ? projectShortcuts(hiddenProjects, [], scope) : projects.tabs} onChange={switchProject}/>}
    <div className="session-target" data-inline={!!target && current < limit} id={targetLabel}>
      {target && <>
        {current < limit && <span>回车打开</span>}
        <strong title={target.title}>{target.title}</strong>
        <span>{current + 1} / {matches.length}</span>
        {current >= limit && <>
          <button type="button" className="btn" key={"locate:" + target.id}
            aria-label={"定位 " + target.title} onClick={locate}>定位</button>
          <button type="button" className="btn" key={"open:" + target.id}
            aria-label={"打开 " + target.title} onClick={() => open(target.id)}>打开</button>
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
        <SessionBranch {...props} open={open} item={item} nested={branches.children.get(item.id)}
          expanded={expanded.includes(item.id)} toggle={() => toggle(item.id)}/>
      </div>)}
      {!matches.length && <SessionEmpty sessions={props.sessions} history={history} filtered={!!query || filter !== "最近"}
        clearProject={() => switchProject()} showAll={() => switchOrigin("all")}/>}
      {matches.length > limit && <button className="ask-more" onClick={() => setLimit(limit + pageSize)}>再显示 {Math.min(pageSize, matches.length - limit)} 条</button>}
    </div>
  </>;
}
