import {
  AppWindow, Bell, Bot, BookOpen, ChevronRight, CircleGauge, Footprints, HeartPulse, House, Inbox,
  Landmark, ListTodo, MessageSquareText, Network, Radar, Receipt, Repeat, Search, Settings2, Sparkles, Sun, Video, Wallet,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { isLiveAgent } from "../lib/agents";
import type { OutsideSession, Task } from "../types";
import { AgentRow, SessionHistory, outsideItem, taskItem } from "./AgentRow";

export type NavKey = string;

interface Item { key: NavKey; label: string; icon: LucideIcon; badge?: number; alert?: boolean }

/** Modules on the roadmap (docs/product-life.md). Kept reachable, but folded away from daily work. */
export const PLANNED: Array<{ group: string; items: Item[] }> = [
  { group: "生活", items: [
    { key: "inbox", label: "收件箱", icon: Inbox },
    { key: "journal", label: "日记", icon: BookOpen },
    { key: "footprints", label: "足迹", icon: Footprints },
    { key: "health", label: "健康", icon: HeartPulse },
  ] },
  { group: "资产", items: [
    { key: "subscriptions", label: "订阅", icon: Repeat },
    { key: "reimburse", label: "报销", icon: Receipt },
    { key: "bills", label: "账单", icon: Wallet },
    { key: "finance", label: "财务", icon: Landmark },
  ] },
  { group: "Homelab", items: [
    { key: "home", label: "智能家居", icon: House },
    { key: "camera", label: "摄像头", icon: Video },
    { key: "overview", label: "概览", icon: CircleGauge },
    { key: "apps", label: "应用", icon: AppWindow },
    { key: "network", label: "路由 · 代理", icon: Network },
    { key: "tailscale", label: "Tailscale", icon: Radar },
    { key: "events", label: "事件 · 告警", icon: Bell },
  ] },
];

const PLANNED_OPEN_KEY = "la.nav.planned";
const readOpen = () => { try { return localStorage.getItem(PLANNED_OPEN_KEY) === "1"; } catch { return false; } };

/** Rank for the rail's agent list: needs you, then working, then the rest by recency; your idle sessions last. */
const RANK: Record<string, number> = { needs: 0, working: 1, queued: 2, idle: 4 };
const RAIL_MAX = 8;

export function Sidebar({ active, onNavigate, onSearch, homeBadge = 0, workflowBadge = 0, xiaociBadge = 0, messageBadge, todoBadge = 0, todoAlert = false, mood,
  agents = [], outside = [], agentTitles = {}, peek, onPeek }: {
  active: NavKey;
  onNavigate: (k: NavKey) => void;
  onSearch: () => void;
  /** things that need you across types (approvals + 需要看) */
  homeBadge?: number;
  workflowBadge?: number;
  /** 小刺's notes waiting for you */
  xiaociBadge?: number;
  messageBadge: number;
  /** pending approvals, else active tasks */
  todoBadge?: number;
  /** badge counts approvals → warning tone */
  todoAlert?: boolean;
  mood: HedgehogMood;
  /** open agent tasks (小刺 itself excluded) */
  agents?: Task[];
  /** sessions you started yourself in a terminal / VS Code / the desktop app */
  outside?: OutsideSession[];
  agentTitles?: Record<string, string>;
  peek?: string | null;
  onPeek?: (id: string) => void;
}) {
  const items = [...agents.map((t) => taskItem(t, agentTitles)), ...outside.filter((o) => o.state !== "stopped").map(outsideItem)]
    .sort((a, b) => (RANK[a.state] ?? 3) - (RANK[b.state] ?? 3) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const live = items.filter((a) => isLiveAgent(a.state)).length;
  // Everything here opens in the panel, your own sessions too, so "more" unfolds the list in place.
  const [allAgents, setAllAgents] = useState(false);
  const shown = allAgents ? items : items.slice(0, RAIL_MAX);
  const plannedActive = PLANNED.some((g) => g.items.some((i) => i.key === active));
  const [open, setOpen] = useState(() => readOpen() || plannedActive);
  const toggle = () => setOpen((o) => {
    try { localStorage.setItem(PLANNED_OPEN_KEY, o ? "0" : "1"); } catch { /* private mode */ }
    return !o;
  });

  const row = (it: Item, small = false) => {
    const Icon = it.icon;
    return (
      <button key={it.key} className={`nav-row${small ? " is-small" : ""}${active === it.key ? " is-active" : ""}`}
        aria-current={active === it.key ? "page" : undefined} onClick={() => onNavigate(it.key)}>
        <span className="nav-icon"><Icon size={small ? 15 : 16} strokeWidth={1.8} /></span>
        <span className="nav-label">{it.label}</span>
        {it.badge ? <span className={`nav-badge${it.alert ? " is-alert" : ""}`} title={it.alert ? "等待审批" : undefined}>{it.badge > 99 ? "99+" : it.badge}</span> : null}
      </button>
    );
  };

  return (
    <aside className="sidebar">
      <button className="brand" onClick={() => onNavigate("today")} aria-label="life-agent 首页">
        <Hedgehog mood={mood} size={32} animate={false} />
        <span className="brand-text">
          <span className="brand-name">life-agent</span>
          <span className="brand-sub">小刺替你看着</span>
        </span>
      </button>

      <nav className="nav-scroll" aria-label="主导航">
        <button className="nav-search" onClick={onSearch}>
          <Search size={15} strokeWidth={1.9} />
          <span>搜索消息</span>
          <kbd className="nav-kbd">⌘K</kbd>
        </button>
        {row({ key: "today", label: "今天", icon: Sun, badge: homeBadge, alert: todoAlert })}
        {row({ key: "xiaoci", label: "小刺", icon: Sparkles, badge: xiaociBadge, alert: xiaociBadge > 0 })}
        {row({ key: "messages", label: "消息", icon: MessageSquareText, badge: messageBadge })}
        {row({ key: "agents", label: "Agent", icon: Bot, badge: workflowBadge, alert: workflowBadge > 0 })}
        {row({ key: "todo", label: "待办", icon: ListTodo, badge: todoBadge, alert: todoAlert })}

        <section className="rail-agents" aria-label="Agent">
          <div className="rail-agents-title">
            <span>最近会话</span>
            <span className="nav-group-hint">{live ? `${live} 个在跑` : "都闲着"}</span>
          </div>
          {items.length > 0 && (
            <div className="rail-agents-list">
              {shown.map((a) => (
                <AgentRow key={a.id} a={a} compact selected={peek === a.id} onOpen={(id) => onPeek?.(id)} />
              ))}
              {items.length > RAIL_MAX && (
                <button className="rail-agents-more" onClick={() => setAllAgents((v) => !v)} aria-expanded={allAgents}>
                  {allAgents ? "收起" : `还有 ${items.length - RAIL_MAX} 个`}
                </button>
              )}
            </div>
          )}
          <SessionHistory outside={outside} compact selected={peek} onOpen={(id) => onPeek?.(id)} />
        </section>

        <div className="nav-group">
          <button className="nav-group-title" onClick={toggle} aria-expanded={open}>
            <ChevronRight size={13} className={`nav-chev${open ? " is-open" : ""}`} />
            <span>规划中</span>
            <span className="nav-group-hint">{PLANNED.reduce((n, g) => n + g.items.length, 0)}</span>
          </button>
          {open && PLANNED.map((g) => (
            <div key={g.group} className="nav-sub">
              <div className="nav-sub-title">{g.group}</div>
              {g.items.map((i) => row(i, true))}
            </div>
          ))}
        </div>
      </nav>

      <div className="nav-footer">
        {row({ key: "settings", label: "设置", icon: Settings2 })}
      </div>
    </aside>
  );
}
