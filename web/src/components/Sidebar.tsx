import { tr } from "@life-agent/language/locale";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { AppearancePicker } from "../packages/appearance";
import { UsageShortcut } from "./UsageShortcut";
import { Settings, BookOpen, GitPullRequest, Bot, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { SessionRail } from "./SessionList";
import type { SessionFilter } from "../lib/sessionList";
import type { Sessions } from "./useSessions";

export type NavKey = string;

interface Item { key: NavKey; label: string; icon: LucideIcon; badge?: number; alert?: boolean }

export function Sidebar({ active, onNavigate, onSearch, memoryBadge = 0, devBadge = 0, homeBadge = 0, workflowBadge = 0, xiaociBadge = 0, messageBadge, approvalAlert = false, mood,
  sessions, onSessions, onNewSession, peek, onPeek }: {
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
  /** badge counts approvals → warning tone */
  approvalAlert?: boolean;
  mood: HedgehogMood;
  sessions: Sessions;
  onNewSession: () => void;
  onSessions: (filter: SessionFilter) => void;
  peek: string | null;
  onPeek: (id: string) => void;
}) {
  const [compact, collapse] = useState(false);
  const row = (it: Item) => {
    const Icon = it.icon;
    return (
      <button key={it.key} className={`nav-row${active === it.key ? " is-active" : ""}`}
        aria-current={active === it.key ? "page" : undefined} onClick={() => onNavigate(it.key)}>
        <span className="nav-icon"><Icon size={16} strokeWidth={1.8} /></span>
        <span className="nav-label">{it.label}</span>
        {it.badge ? <span className={`nav-badge${it.alert ? " is-alert" : ""}`} title={it.alert ? tr("等待审批") : undefined}>{it.badge > 99 ? "99+" : it.badge}</span> : null}
      </button>
    );
  };

  return (
    <aside className="sidebar">
      <div className="rail-top">
        <button className="brand" onClick={() => onNavigate("today")} aria-label={tr("小刺工作台首页")}>
          <Hedgehog mood={mood} size={32} animate={false} />
          <span className="brand-name">{tr("小刺工作台")}</span>
        </button>
        <AppearancePicker />
        <UsageShortcut />
        <button className="rail-search" aria-label={tr("搜索会话与消息")} title={tr("搜索会话与消息 (⌘K)")} onClick={onSearch}><Search size={17}/></button>
      </div>
      <nav className="nav-scroll" aria-label={tr("主导航")}>
        <button className="rail-fold" aria-expanded={!compact} aria-controls="rail-pages" onClick={() => collapse(!compact)}>
          {tr("工作台")} <ChevronDown size={15}/></button>
        <div id="rail-pages" hidden={compact}>
        <div className="rail-primary">
          {row({ key: "today", label: tr("今天"), icon: Sun, badge: homeBadge, alert: approvalAlert })}
          {row({ key: "xiaoci", label: tr("小刺"), icon: Sparkles, badge: xiaociBadge, alert: xiaociBadge > 0 })}
          {row({ key: "personal", label: tr("待办"), icon: ListTodo })}
          {row({ key: "messages", label: tr("消息"), icon: MessageSquareText, badge: messageBadge })}

          {row({ key: "agents", label: "Agent", icon: Bot, badge: workflowBadge, alert: workflowBadge > 0 })}
          {row({ key: "memory", label: tr("记忆"), icon: BookOpen, badge: memoryBadge })}
          {row({ key: "dev", label: tr("研发"), icon: GitPullRequest, badge: devBadge })}
          {row({ key: "settings", label: tr("设置"), icon: Settings })}
        </div>
        </div>
        <SessionRail onNewSession={onNewSession} sessions={sessions} selected={peek} open={onPeek} search={onSessions} />
      </nav>
    </aside>
  );
}
