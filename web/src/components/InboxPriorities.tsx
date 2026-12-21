import { collect } from "./PersonalPage";
import { useState } from "react";
import { InboxTriage } from "./InboxTriage";
import { isMock, postJSON, req } from "../api";
import { PriorityBrief, type Action, type Brief, type Item } from "../packages/priority";
import { messageSummary, messageText } from "../packages/message-display";
import type { Source } from "../types";

const load = async () => {
  const brief = await req<Brief>("/api/priorities");
  return { ...brief, items: (brief.items ?? []).map(item => ({
    ...item, title: messageSummary(item.title), text: messageText(item.text),
  })) };
};
const change = (action: Action) => postJSON<void>("/api/priorities", action, { "X-Lifeagent-Admin": "1" });

export function InboxPriorities({ sources, filters, compact = false, home, version = 0, onExpand, onChat, onBrief, onDelegate, sourceStatus }: {
  sources: Source[]; filters?: string[]; compact?: boolean; home?: boolean; version?: number;
  onExpand?: () => void; onChat: (id: string) => void;
  onBrief?: (brief: Brief) => void; onDelegate?: (item: Item) => void; sourceStatus?: string;
}) {
  const [revision, setRevision] = useState(0);
  const source = sources.find(entry => entry.id === "extension:larkx:larkx");
  if (isMock()) return home ? <section className="priority priority-home" aria-label="今日重点">
    <h3>今日重点</h3><p>示例模式不读取飞书消息</p>
  </section> : null;
  if (!source || (filters?.length && !filters.includes(source.id))) return null;
  const last = source.last_sync_at ? new Date(source.last_sync_at) : null;
  const synced = last && `上次同步 ${last.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
  const status = sourceStatus || (source.state === "syncing" ? "正在同步" : source.state === "ok" ? "" : "未连接，显示已保存事项");
  const sync = [status, synced].filter(Boolean).join(" · ") || "等待首次同步";
  const settings = home && <InboxTriage onChange={() => setRevision(value => value + 1)} />;
  return <PriorityBrief onCollect={item => collect("message:" + item.id, item.title, item.conversation, item.chat, item.due)} {...{ compact, home, load, change, sync, onExpand, onChat, onBrief, onDelegate, settings }} version={version + revision} />;
}
