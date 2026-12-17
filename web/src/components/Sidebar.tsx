import { AppearancePicker } from "../packages/appearance";
import { Settings, BookOpen, GitPullRequest, Bot, ListChecks, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { SessionRail } from "./SessionList";
import type { SessionFilter } from "../lib/sessionList";
import type { Sessions } from "./useSessions";

export type NavKey = string;

interface Item { key: NavKey; label: string; icon: LucideIcon; badge?: number; alert?: boolean }

export function Sidebar({ groupSize, active, onNavigate, onSearch, memoryBadge = 0, devBadge = 0, homeBadge = 0, workflowBadge = 0, xiaociBadge = 0, messageBadge, todoBadge = 0, todoAlert = false, mood,
  sessions, onSessions, onNewSession, peek, onPeek }: {
  groupSize: number;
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
  sessions: Sessions;
  onNewSession: () => void;
  onSessions: (filter: SessionFilter) => void;
  peek: string | null;
  onPeek: (id: string) => void;
}) {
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
      <div className="rail-top">
        <button className="brand" onClick={() => onNavigate("today")} aria-label="life-agent 首页">
          <Hedgehog mood={mood} size={32} animate={false} />
          <span className="brand-name">Life Agent</span>
        </button>
        <AppearancePicker />
        <button className="rail-search" aria-label="搜索会话与消息" title="搜索会话与消息 (⌘K)" onClick={onSearch}><Search size={17}/></button>
      </div>
      <nav className="nav-scroll" aria-label="主导航">
        <div className="rail-primary">
          {row({ key: "today", label: "今天", icon: Sun, badge: homeBadge, alert: todoAlert })}
          {row({ key: "xiaoci", label: "和小刺对话", icon: Sparkles, badge: xiaociBadge, alert: xiaociBadge > 0 })}
          {row({ key: "personal", label: "待办", icon: ListTodo })}
          {row({ key: "messages", label: "消息", icon: MessageSquareText, badge: messageBadge })}
          {row({ key: "settings", label: "设置", icon: Settings })}
        </div>
        <div className="rail-quick">
          {row({ key: "agents", label: "Agent", icon: Bot, badge: workflowBadge, alert: workflowBadge > 0 })}
          {row({ key: "todo", label: "任务", icon: ListChecks, badge: todoBadge, alert: todoAlert })}
          {row({ key: "memory", label: "记忆", icon: BookOpen, badge: memoryBadge })}
          {row({ key: "dev", label: "研发", icon: GitPullRequest, badge: devBadge })}
        </div>
        <SessionRail onNewSession={onNewSession} pageSize={groupSize} sessions={sessions} selected={peek} open={onPeek} search={onSessions} />
      </nav>
    </aside>
  );
}
