import { OriginSwitch, type Origin } from "../packages/origin";
import { CheckCheck, Loader, Plus, ShieldAlert, Inbox as InboxIcon, Server, Users } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { api, ApiError, isMock, subscribe } from "../api";
import { relTime } from "../lib/time";
import { isLead, RUNTIME_LABEL, STATUS, TEAM_PHASE } from "../lib/task";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { StatusPill, type Health } from "./StatusPill";
import { TaskDetail } from "./TaskDetail";
import type { Counts, NodeStatus, Task, TaskFilter } from "../types";

const FILTERS: Array<{ f: TaskFilter; label: string; icon: LucideIcon }> = [
  { f: "active", label: "进行中", icon: Loader },
  { f: "approvals", label: "待审批", icon: ShieldAlert },
  { f: "done", label: "已完成", icon: CheckCheck },
  { f: "all", label: "全部", icon: InboxIcon },
];

const EMPTY: Record<TaskFilter, string> = {
  active: "没有进行中的任务。点「新建任务」，或在任意会话里点「交给 Agent」",
  approvals: "没有等待审批的操作",
  done: "还没有已关闭的任务",
  all: "还没有任务",
};

function TaskRow({ t, selected, onSelect, agentTitle, kids = [], child = false }: {
  t: Task; selected: boolean; onSelect: () => void; agentTitle?: string; kids?: Task[]; child?: boolean;
}) {
  // A lead shows its team phase (the user-facing state) instead of its own turn status.
  const lead = isLead(t) && t.team?.phase && !["waiting_approval", "failed", "cancelled", "done"].includes(t.status);
  const st = lead ? TEAM_PHASE[t.team!.phase!] : STATUS[t.status];
  const approvals = t.pending_approvals + kids.reduce((n, k) => n + k.pending_approvals, 0);
  return (
    <li>
      <button className={`task-row${selected ? " is-selected" : ""}${child ? " is-child" : ""}`} onClick={onSelect}>
        <span className={`task-dot tone-${st.tone}`} aria-hidden />
        <span className="conv-main">
          <span className="conv-line1">
            <span className="conv-title">{t.title}</span>
            <span className="conv-time">{relTime(t.updated_at)}</span>
          </span>
          <span className="conv-line2">
            <span className={`task-pill tone-${st.tone}`}>{st.label}</span>
            {t.automatic && <span className="task-team">自动化</span>}
            {isLead(t) && <span className="task-team" title="团队任务"><Users size={11} /> {kids.length || ""}</span>}
            {t.team?.role === "note" && <span className="task-team" title="小刺派出的便签">便签</span>}
            {agentTitle && <span className="task-agent">{agentTitle}</span>}
            <span className="task-chips">{t.node} · {t.workspace} · {RUNTIME_LABEL[t.runtime] ?? t.runtime}</span>
            {approvals > 0 && <span className="task-approvals" title="等待审批"><ShieldAlert size={12} /> {approvals}</span>}
          </span>
        </span>
      </button>
    </li>
  );
}

export function TasksPage({ initialOrigin = "manual", onCounts, initialFilter, initialTask, nav, onNewTask }: {
  onCounts: (c: Counts) => void;
  onNewTask: () => void;
  initialOrigin?: Origin;
  initialFilter?: TaskFilter;
  initialTask?: string;
  nav: string; // changes whenever the hash changes, to re-apply deep links
}) {
  const [origin, setOrigin] = useState<Origin>(initialOrigin);
  const request = useRef(0);
  const navigation = useRef(0);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<TaskFilter>(initialFilter ?? "active");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selected, setSelected] = useState<string | null>(initialTask ?? null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [nodes, setNodes] = useState<NodeStatus[]>([]);
  const [disabled, setDisabled] = useState("");
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [agentTitles, setAgentTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    api.agents().then((as) => setAgentTitles(Object.fromEntries(as.map((a) => [a.name, a.title || a.name])))).catch(() => {});
  }, []);
  const titleOf = (t: Task) => (t.agent ? agentTitles[t.agent] ?? t.agent : undefined);

  // deep links: #/todo?f=approvals&t=<task id>
  useEffect(() => {
    setFilter(initialFilter ?? "active");
    setOrigin(initialOrigin);
    setSelected(initialTask ?? null);
    const token = ++navigation.current;
    if (initialTask) {
      api.task(initialTask).then(t => {
        if (token === navigation.current) setOrigin(t.automatic ? "automatic" : "manual");
      }).catch(() => {});
    }
    return () => { navigation.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav]);

  const loadCounts = useCallback(() => api.counts().then((c) => { setCounts(c); onCounts(c); }).catch(() => {}), [onCounts]);
  const loadNodes = useCallback(() => api.nodes().then((n) => { setNodes(n); setDisabled(""); }).catch((e) => {
    if (e instanceof ApiError && e.status === 503) setDisabled(e.message);
  }), []);
  const loadList = useCallback(() => {
    const status = filter === "approvals" || filter === "all" ? (filter === "all" ? "" : "active") : filter;
    const ticket = ++request.current;
    return api.tasks(status, filter === "approvals" ? "approvals" : origin)
      // 小刺 itself lives on its own page; its notes stay here as ordinary tasks.
      .then((list) => list.filter((t) => t.team?.role !== "main"))
      .then(list => { if (ticket === request.current) { setTasks(list); setError(""); } })
      .catch(e => {
        if (ticket !== request.current) return;
        if (e instanceof ApiError && e.status === 503) setDisabled(e.message);
        else setError("任务加载失败");
      })
      .finally(() => { if (ticket === request.current) setLoading(false); });
  }, [filter, origin]);

  // Clear the previous source before painting the new tab, even on a slow connection.
  useLayoutEffect(() => {
    setTasks([]); setError(""); setLoading(true);
    void loadList();
    return () => { request.current++; };
  }, [loadList]);
  useEffect(() => { loadCounts(); loadNodes(); const t = setInterval(loadNodes, 30_000); return () => clearInterval(t); }, [loadCounts, loadNodes]);

  const refresh = useRef<() => void>(() => {});
  refresh.current = () => { loadList(); loadCounts(); setVersion((v) => v + 1); };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => refresh.current(), 400); });
    // Mock mode has no SSE: poll so the timeline still feels alive.
    const poll = isMock() ? setInterval(() => refresh.current(), 5000) : undefined;
    return () => { clearTimeout(timer); unsub(); if (poll) clearInterval(poll); };
  }, []);

  const pick = (id: string | null, nextFilter = filter, nextOrigin = origin) => {
    navigation.current++;
    setSelected(id);
    setFilter(nextFilter);
    setOrigin(nextOrigin);
    const params = new URLSearchParams();
    if (id) params.set("t", id);
    if (nextFilter !== "active") params.set("f", nextFilter);
    if (nextOrigin === "automatic") params.set("origin", nextOrigin);
    history.replaceState(null, "", `#/todo${params.size ? "?" + params : ""}`);
  };

  const online = nodes.filter((n) => n.online);
  // Subtasks nest under their lead when the lead is in the list.
  const ids = new Set(tasks.map((t) => t.id));
  const kidsOf = new Map<string, Task[]>();
  for (const t of tasks) if (t.parent_id && ids.has(t.parent_id)) kidsOf.set(t.parent_id, [...(kidsOf.get(t.parent_id) ?? []), t]);
  const top = tasks.filter((t) => !(t.parent_id && ids.has(t.parent_id)));
  const approvals = counts?.approvals ?? 0;
  const nodeHealth: { health: Health; label: string } = disabled ? { health: "off", label: "未启用 Agent" }
    : nodes.length === 0 ? { health: "off", label: "没有机器接入" }
    : online.length === nodes.length ? { health: "ok", label: `${nodes.length} 台机器在线` }
    : { health: online.length ? "warn" : "err", label: `${online.length}/${nodes.length} 台机器在线` };

  return (
    <div className={`page${selected ? " has-detail" : ""}`}>
      <header className="page-head">
        <div className="page-title-row">
          <h1 title="交给 Agent 的任务；需要你批准的操作会推到这里，任何设备上先点的那一下生效">任务</h1>
          {isMock() && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}
          <span className="page-title-actions">
            <StatusPill health={nodeHealth.health} label={nodeHealth.label}>
              {() => disabled ? <div className="status-empty">未启用 Agent 协同：{disabled}</div>
                : nodes.length === 0 ? <div className="status-empty">没有机器接入。hub 打开 node.enabled，或在其它机器运行 lifeagent node</div>
                : (
                  <ul className="status-list" aria-label="机器状态">
                    {nodes.map((n) => (
                      <li key={n.name}>
                        <div className={`status-item${n.online ? " state-ok" : " state-disabled"}`}>
                          <Server size={15} className="status-item-icon" />
                          <span className="status-item-main">
                            <span className="status-item-name">{n.name}</span>
                            <span className="status-item-sub">
                              {n.online
                                ? `${n.info?.workspaces.length ?? 0} 个工作区 · ${n.info?.runtimes.map((r) => `${RUNTIME_LABEL[r.name] ?? r.name} ${r.error ? `不可用：${r.error}` : r.version}`).join("、") || "无运行时"}`
                                : `离线 · 最后在线 ${relTime(n.last_seen)}`}
                            </span>
                          </span>
                          <span className="source-dot" />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
            </StatusPill>
            <button className="btn btn-primary" onClick={onNewTask} disabled={!!disabled} aria-label="新建任务"><Plus size={14} /> <span className="btn-label">新建任务</span></button>
          </span>
        </div>
        <div className="task-scope">
          <OriginSwitch label="任务来源" value={origin} onChange={next => {
            pick(null, filter === "approvals" ? "active" : filter, next);
          }} />
          {filter === "approvals" && <small className="muted">待审批包含两种来源</small>}
        </div>
        <div className="tabs" role="tablist">
          {FILTERS.map(({ f, label, icon: Icon }) => {
            const auto = counts?.tasks_automatic ?? 0;
            const active = origin === "automatic" ? auto : (counts?.tasks_active ?? 0) - auto;
            const n = f === "approvals" ? approvals : f === "active" ? active : 0;
            return (
              <button key={f} role="tab" aria-selected={filter === f}
                className={`tab${filter === f ? " is-active" : ""}${f === "approvals" && n > 0 ? " tone-warn" : ""}`}
                onClick={() => { if (filter !== f) pick(null, f); }}>
                <Icon size={15} strokeWidth={1.9} />
                <span>{label}</span>
                {n > 0 ? <span className="tab-count">{n}</span> : null}
              </button>
            );
          })}
        </div>
      </header>

      {disabled ? (
        <div className="placeholder">
          <Hedgehog mood="sleepy" size={64} />
          <h2>还没有启用 Agent 协同</h2>
          <p>在 config.yaml 里打开 <code>node.enabled</code> 并配置工作区，或让其它机器用 <code>lifeagent node</code> 接入</p>
          <p className="muted">{disabled}</p>
        </div>
      ) : (
        <div className={`panes${selected ? " has-selection" : ""}`}>
          <div className="pane-list">
            {error && <div role="alert" className="notice">{error} <button onClick={loadList}>重试</button></div>}
            {loading && tasks.length === 0 ? <div className="list-empty">加载中…</div>
              : tasks.length === 0 ? (
                <div className="list-empty">
                  <Hedgehog mood={filter === "approvals" ? "happy" : "idle"} size={64} />
                  <span>{error ? "" : origin === "automatic" && filter === "active" ? "暂无进行中的自动化任务" : EMPTY[filter]}{filter === "active" && online.length === 0 ? <><br />（当前没有在线机器）</> : null}</span>
                </div>
              )
              : (
                <ul className="conv-list">
                  {top.map((t) => {
                    const kids = (kidsOf.get(t.id) ?? []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
                    return [
                      <TaskRow key={t.id} t={t} selected={t.id === selected} onSelect={() => pick(t.id)} agentTitle={titleOf(t)} kids={kids} />,
                      ...kids.map((k) => <TaskRow key={k.id} t={k} child selected={k.id === selected} onSelect={() => pick(k.id)} agentTitle={titleOf(k)} />),
                    ];
                  })}
                </ul>
              )}
          </div>
          <div className="pane-thread">
            {selected ? (
              <>
                <button className="back-mobile" onClick={() => pick(null)}>← 返回</button>
                <TaskDetail taskId={selected} version={version} onChanged={() => refresh.current()} onOpen={pick} agentTitles={agentTitles} />
              </>
            ) : (
              <div className="thread-placeholder">
                <Hedgehog mood="idle" size={64} />
                <span>选一个任务看看进展</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
