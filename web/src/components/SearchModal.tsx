import { tr } from "@life-agent/language/locale";
import { PenLine, Plus, Search, X } from "lucide-react";
import { useNewDrafts } from "../lib/useTaskDraft";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { QueryFeedback, useQueryRecovery } from "../packages/controls";
import { api } from "../api";
import { messageText } from "../packages/message-display";
import { PlatformMark } from "../platform";
import { listTime } from "../lib/time";
import type { SearchHit } from "../types";
import type { SessionFilter } from "../lib/sessionList";
import type { Sessions } from "./useSessions";
import { SessionPicker, type PickerPosition } from "./SessionList";
import { ActivityInbox, type ActivityProps } from "../packages/inbox/activity";

export type SearchMode = "消息" | "动态" | SessionFilter;

export function SearchModal({ inline, position, remember, onNew, mode, setMode, onClose, onPick, sessions, selected, onOpen, openMatch, activity }: {
  inline: boolean;
  position?: PickerPosition;
  remember: (value: PickerPosition) => void;
  onNew: (href?: string) => void;
  mode: SearchMode;
  setMode: (mode: SearchMode) => void;
  activity: ActivityProps;
  onClose: () => void;
  onPick: (h: SearchHit) => void;
  sessions: Sessions;
  selected: string | null;
  onOpen: (id: string) => void;
  openMatch: (id: string, seq: number) => void;
}) {
  const browseByTouch = inline || window.matchMedia("(pointer: coarse)").matches;
  const drafts = useNewDrafts();
  const browsing = mode !== "消息" && mode !== "动态";
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (inline) return;
    const el = dialog.current!;
    el.showModal();
    if (!browseByTouch) el.querySelector("input")?.focus();
    return () => el.close();
  }, [browseByTouch, inline]);
  const createLabel = drafts.length ? tr("继续草稿") : tr("新建会话");
  const header = (tools?: ReactNode, beforeActivity?: () => void) => <>
    <div className="session-tabs">
      <button aria-pressed={browsing} onClick={() => setMode("最近")}>{tr("会话")}</button>
      <button aria-label={tr("会话动态")} aria-pressed={mode === "动态"} onClick={() => {
        beforeActivity?.();
        setMode("动态");
      }}>
        {inline ? tr("动态") : tr("会话动态")}
      </button>
      {(!inline || mode === "消息") && <button aria-pressed={mode === "消息"} onClick={() => setMode("消息")}>{tr("消息")}</button>}
      {tools}
      <button className="picker-create" aria-label={createLabel} title={createLabel} onClick={() => onNew()}>
        {inline && drafts.length ? <PenLine size={19}/> : <Plus size={inline ? 21 : 15}/>}
        <span>{inline ? drafts.length ? tr("草稿") : tr("新建") : createLabel}</span>
      </button>
      <button aria-label={tr("关闭搜索")} title={tr("关闭 (Esc)")} onClick={onClose}><X size={inline ? 19 : 16}/></button>
    </div>
    {browsing && drafts.length > 1 && <nav className="draft-choices" aria-label={tr("未发送的新会话")}>
      {drafts.map(item => <button key={item.href} onClick={() => onNew(item.href)}>{tr("草稿 ·")} {item.label}</button>)}
    </nav>}
  </>;
  return <dialog open={inline || undefined} className={inline ? "modal session-search tab-page" : "modal session-search"} ref={dialog} aria-label={tr("搜索会话与消息")}
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); onClose(); }
    }}
    onCancel={onClose} onMouseDown={e => { if (!inline && e.target === e.currentTarget) onClose(); }}>
    {(!inline || !browsing) && header()}
    {mode === "消息" ? <MessageSearch onPick={onPick}/> : mode === "动态" ? <ActivityInbox {...activity}/> :
      <SessionPicker mobile={inline ? { header, messages: () => setMode("消息") } : undefined}
        position={position} remember={remember} browseByTouch={browseByTouch} initial={mode} sessions={sessions} selected={selected} open={onOpen} openMatch={openMatch}/>}
  </dialog>;
}

function MessageSearch({ onPick }: { onPick: (h: SearchHit) => void }) {
  const [q, setQ] = useState("");
  const term = q.trim();
  const query = useQueryRecovery(term || null, api.search, 200, () => 0);
  const hits = query.data ?? [];
  const [cursor, setCursor] = useState(0);
  const results = useRef<HTMLUListElement>(null);

  return <>
    <div className="modal-input">
      <Search size={16} className="muted" />
      <input
        autoFocus ref={query.input} aria-label={tr("搜索消息")}
        value={q}
        placeholder={tr("搜索所有渠道的消息、联系人、群名…")}
        onChange={(e) => {
          setQ(e.target.value);
          setCursor(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat && hits[cursor]) onPick(hits[cursor]);
          }
          if (hits.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const next = Math.max(0, Math.min(cursor + (e.key === "ArrowDown" ? 1 : -1), hits.length - 1));
            setCursor(next);
            results.current?.children[next]?.scrollIntoView({ block: "nearest" });
          }
        }}
      />
      <kbd className="nav-kbd">Esc</kbd>
    </div>
    <ul ref={results} className="modal-results message-results">
      {!term ? <li className="modal-hint">{tr("输入关键词，搜索所有渠道的消息")}</li>
        : query.busy || query.error ? <li className="modal-hint">
          <QueryFeedback query={query} label={tr("消息搜索结果")}/>
        </li>
        : !hits.length && <li className="modal-hint" role="status">{tr("没有找到“")}{term}”</li>}
      {hits.map((h, i) => (
        <li key={h.id}>
          <button className={`hit${i === cursor ? " is-cursor" : ""}`} onClick={() => onPick(h)}>
            <PlatformMark platform={h.platform} size={16} />
            <span className="hit-main">
              <span className="hit-line1"><b>{h.conversation_title}</b><span className="muted"> · {h.sender_name}</span></span>
              <span className="hit-text">{h.subject ? `${h.subject} — ` : ""}{h.platform === "feishu" || h.conversation_id.startsWith("extension:larkx:") ? messageText(h.text, h.type) : h.text}</span>
            </span>
            <span className="conv-time">{listTime(h.sent_at)}</span>
          </button>
        </li>
      ))}
    </ul>
  </>;
}
