import { Plus, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { QueryFeedback, useQueryRecovery } from "../packages/controls";
import { api } from "../api";
import { PlatformMark } from "../platform";
import { listTime } from "../lib/time";
import type { SearchHit } from "../types";
import type { SessionFilter } from "../lib/sessionList";
import type { Sessions } from "./useSessions";
import { SessionPicker } from "./SessionList";

type Mode = "消息" | SessionFilter;

export function SearchModal({ onNew, mode, setMode, onClose, onPick, sessions, selected, onOpen }: {
  onNew: () => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  onClose: () => void;
  onPick: (h: SearchHit) => void;
  sessions: Sessions;
  selected: string | null;
  onOpen: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(true);
  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => {
      el.close();
      if (restoreFocus.current && opener.current?.isConnected) {
        opener.current.focus({ preventScroll: true });
      }
    };
  }, []);
  const handleNew = () => { restoreFocus.current = false; onNew(); };
  const handlePick = (h: SearchHit) => { restoreFocus.current = false; onPick(h); };
  const handleOpen = (id: string) => { restoreFocus.current = false; onOpen(id); };
  return <dialog className="modal session-search" ref={dialog} aria-label="搜索会话与消息"
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); onClose(); }
    }}
    onCancel={onClose} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="session-tabs">
      <button aria-pressed={mode !== "消息"} onClick={() => { if (mode === "消息") setMode("最近"); }}>会话</button>
      <button aria-pressed={mode === "消息"} onClick={() => setMode("消息")}>消息</button>
      <button className="picker-create" onClick={handleNew}><Plus size={15}/>新建会话</button>
      <button aria-label="关闭搜索" title="关闭 (Esc)" onClick={onClose}><X size={16}/></button>
    </div>
    {mode === "消息" ? <MessageSearch onPick={handlePick}/> :
      <SessionPicker initial={mode} sessions={sessions} selected={selected} open={handleOpen}/>}
  </dialog>;
}

function MessageSearch({ onPick }: { onPick: (h: SearchHit) => void }) {
  const [q, setQ] = useState("");
  const term = q.trim();
  const query = useQueryRecovery(term || null, api.search, 200, () => 0);
  const hits = query.data ?? [];
  const [cursor, setCursor] = useState(0);
  const active = hits.length ? Math.min(cursor, hits.length - 1) : -1;
  const results = useRef<HTMLUListElement>(null);

  return <>
    <div className="modal-input">
      <Search size={16} className="muted" />
      <input
        autoFocus ref={query.input} aria-label="搜索消息"
        value={q}
        placeholder="搜索所有渠道的消息、联系人、群名…"
        onChange={(e) => {
          setQ(e.target.value);
          setCursor(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat && active >= 0 && hits[active]) onPick(hits[active]);
          }
          if (hits.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const next = Math.max(0, Math.min(active + (e.key === "ArrowDown" ? 1 : -1), hits.length - 1));
            setCursor(next);
            results.current?.children[next]?.scrollIntoView({ block: "nearest" });
          }
        }}
      />
      {q && <button type="button" className="query-clear" aria-label="清除搜索" title="清除搜索"
        onClick={() => { setQ(""); setCursor(0); query.input.current?.focus({ preventScroll: true }); }}>
        <X size={16} aria-hidden="true"/>
      </button>}
      <kbd className="nav-kbd">Esc</kbd>
    </div>
    <ul ref={results} className="modal-results message-results">
      {!term ? <li className="modal-hint">输入关键词，搜索所有渠道的消息</li>
        : query.busy || query.error ? <li className="modal-hint">
          <QueryFeedback query={query} label="消息搜索结果"/>
        </li>
        : !hits.length && <li className="modal-hint" role="status">没有找到“{term}”</li>}
      {hits.map((h, i) => (
        <li key={h.id}>
          <button className={`hit${i === active ? " is-cursor" : ""}`} onClick={() => onPick(h)}>
            <PlatformMark platform={h.platform} size={16} />
            <span className="hit-main">
              <span className="hit-line1"><b>{h.conversation_title}</b><span className="muted"> · {h.sender_name}</span></span>
              <span className="hit-text">{h.subject ? `${h.subject} — ` : ""}{h.text}</span>
            </span>
            <span className="conv-time">{listTime(h.sent_at)}</span>
          </button>
        </li>
      ))}
    </ul>
  </>;
}
