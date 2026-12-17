import { Plus, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);
  return <dialog className="modal session-search" ref={dialog} aria-label="搜索会话与消息"
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); onClose(); }
    }}
    onCancel={onClose} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="session-tabs">
      <button aria-pressed={mode !== "消息"} onClick={() => setMode("最近")}>会话</button>
      <button aria-pressed={mode === "消息"} onClick={() => setMode("消息")}>消息</button>
      <button className="picker-create" onClick={onNew}><Plus size={15}/>新建会话</button>
      <button aria-label="关闭搜索" title="关闭 (Esc)" onClick={onClose}><X size={16}/></button>
    </div>
    {mode === "消息" ? <MessageSearch onPick={onPick}/> :
      <SessionPicker initial={mode} sessions={sessions} selected={selected} open={onOpen}/>}
  </dialog>;
}

function MessageSearch({ onPick }: { onPick: (h: SearchHit) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    const t = q.trim();
    if (!t) { setBusy(false); setHits([]); return; }
    let live = true;
    setBusy(true);
    const h = setTimeout(() => {
      api.search(t).then((r) => { if (live) { setHits(r); setCursor(0); } }).catch(() => live && setHits([])).finally(() => live && setBusy(false));
    }, 200);
    return () => { live = false; clearTimeout(h); };
  }, [q]);

  return <>
    <div className="modal-input">
      <Search size={16} className="muted" />
      <input
        autoFocus
        value={q}
        placeholder="搜索所有渠道的消息、联系人、群名…"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
          if (e.key === "Enter" && hits[cursor]) onPick(hits[cursor]);
        }}
      />
      <kbd className="nav-kbd">Esc</kbd>
    </div>
    <ul className="modal-results">
      {!q.trim() && <li className="modal-hint">输入关键词，搜索所有渠道的消息</li>}
      {q.trim() && !busy && hits.length === 0 && <li className="modal-hint">没有找到“{q}”</li>}
      {hits.map((h, i) => (
        <li key={h.id}>
          <button className={`hit${i === cursor ? " is-cursor" : ""}`} onMouseEnter={() => setCursor(i)} onClick={() => onPick(h)}>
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
