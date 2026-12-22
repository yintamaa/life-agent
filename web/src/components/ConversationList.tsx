import type { ReactNode } from "react";
import { AtSign, BellRing } from "lucide-react";
import { feishuPreview } from "./FeishuContent";
import { summarizeCard } from "../lib/preview";
import { Avatar } from "./Avatar";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { listTime } from "../lib/time";
import type { Conversation } from "../types";

export function ConversationList({ items, pending, selected, onSelect, loading, emptyText, emptyMood = "idle", errorState }: {
  items: Conversation[];
  pending?: Record<string, number>;
  selected?: string;
  onSelect: (c: Conversation) => void;
  loading: boolean;
  emptyText: string;
  emptyMood?: HedgehogMood;
  errorState?: ReactNode;
}) {
  if (!items.length) {
    if (errorState) return <div className="list-empty is-recovery">{errorState}</div>;
    return loading ? <div className="list-empty">加载中…</div> : (
      <div className="list-empty"><Hedgehog mood={emptyMood} size={64} /><span>{emptyText}</span></div>
    );
  }
  return (
    <ul className="conv-list" role="listbox" aria-label="会话">
      {items.map((c) => {
        const body = c.platform === "feishu" || c.source === "extension:larkx:larkx" ? summarizeCard(feishuPreview(c.last_preview)) : c.last_preview;
        const preview = c.kind === "group" && c.last_sender ? `${c.last_sender}：${body}` : body;
        return (
          <li key={c.id}>
            <button
              role="option"
              aria-selected={selected === c.id}
              className={`conv-row${selected === c.id ? " is-selected" : ""}${c.unread > 0 ? " is-unread" : ""}`}
              onClick={() => onSelect(c)}
            >
              <Avatar title={c.title} src={c.avatar} platform={c.platform} />
              <span className="conv-main">
                <span className="conv-line1">
                  <span className="conv-title">{c.title}</span>
                  {c.is_alert && <BellRing size={12} className="conv-alert" />}
                  <span className="conv-time">{listTime(c.last_message_at)}</span>
                </span>
                <span className="conv-line2">
                  {c.mentions > 0 && <span className="conv-at"><AtSign size={11} strokeWidth={2.4} />我</span>}
                  {!!pending?.[c.id] && <span className="conv-at" title="工作流待确认">{pending[c.id]} 待确认</span>}
                  <span className="conv-preview">{preview}</span>
                  {c.unread > 0 && <span className="conv-unread">{c.unread > 99 ? "99+" : c.unread}</span>}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
