import { BookOpen, GitPullRequest, Bot, ChevronRight, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { isLiveAgent } from "../lib/agents";
import type { OutsideSession, Task } from "../types";
import { AgentRow, SessionHistory, outsideItem, taskItem } from "./AgentRow";

export type NavKey = string;

interface Item { key: NavKey; label: string; icon: LucideIcon; badge?: number; alert?: boolean }

/** Rank for the rail's agent list: needs you, then working, then the rest by recency; your idle sessions last. */
const RANK: Record<string, number> = { needs: 0, working: 1, queued: 2, idle: 4 };
const RAIL_MAX = 8;

export function Sidebar({ active, onNavigate, onSearch, memoryBadge = 0, devBadge = 0, homeBadge = 0, workflowBadge = 0, xiaociBadge = 0, messageBadge, todoBadge = 0, todoAlert = false, mood,
  agents = [], outside = [], agentTitles = {}, peek, onPeek }: {
  active: NavKey;
  onNavigate: (k: NavKey) => void;
  onSearch: () => void;
  /** things that need you across types (approvals + 需要看) */
  memoryBadge?: number;
  devBadge?: number;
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
  const [recent, setRecent] = useState<"closed" | "short" | "all">("short");
  const open = recent !== "closed";
  const shown = recent === "all" ? items : items.slice(0, RAIL_MAX);

  const row = (it: Item) => {
    const Icon = it.icon;
    return (
      <button key={it.key} className={`nav-row${active === it.key ? " is-active" : ""}`}
        aria-current={active === it.key ? "page" : undefined} onClick={() => onNavigate(it.key)}>
        <span className="nav-icon"><Icon size={16} strokeWidth={1.8} /></span>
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
        {row({ key: "memory", label: "记忆", icon: BookOpen, badge: memoryBadge })}
        {row({ key: "dev", label: "研发", icon: GitPullRequest, badge: devBadge })}

        {items.length > 0 && (
          <section className="rail-agents" aria-label="最近会话">
            <button className="rail-agents-title" aria-expanded={open} aria-controls="recent-sessions"
              onClick={() => setRecent(open ? "closed" : "short")}>
              <ChevronRight size={13} className={`nav-chev${open ? " is-open" : ""}`} aria-hidden />
              <span>最近会话</span>
              <span className="nav-group-hint">{live ? `${live} 个在跑` : "都闲着"}</span>
            </button>
            <div id="recent-sessions" hidden={!open}>
              {open && <div className="rail-agents-list">
                {shown.map((a) => (
                  <AgentRow key={a.id} a={a} compact selected={peek === a.id} onOpen={(id) => onPeek?.(id)} />
                ))}
                {items.length > RAIL_MAX && (
                  <button className="rail-agents-more" onClick={() => setRecent(recent === "all" ? "short" : "all")} aria-expanded={recent === "all"}>
                    {recent === "all" ? `收起到 ${RAIL_MAX} 条` : `还有 ${items.length - RAIL_MAX} 个`}
                  </button>
                )}
              </div>}
            </div>
          </section>
        )}
        <SessionHistory outside={outside} compact selected={peek} onOpen={(id) => onPeek?.(id)} />
      </nav>
    </aside>
  );
}
