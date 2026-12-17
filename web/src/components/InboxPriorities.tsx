import { isMock, postJSON, req } from "../api";
import { PriorityBrief, type Action, type Brief } from "../packages/priority";
import type { Source } from "../types";

const load = () => req<Brief>("/api/priorities");
const change = (action: Action) => postJSON<void>("/api/priorities", action, { "X-Lifeagent-Admin": "1" });

export function InboxPriorities({ sources, filters, compact = false, home, version = 0, onExpand, onChat }: {
  sources: Source[]; filters?: string[]; compact?: boolean; home?: boolean; version?: number;
  onExpand?: () => void; onChat: (id: string) => void;
}) {
  const source = sources.find(entry => entry.id === "extension:larkx:larkx");
  if (isMock() || !source || (filters?.length && !filters.includes(source.id))) return null;
  const sync = source.state === "ok" || source.state === "syncing"
    ? source.last_sync_at ? `上次同步 ${new Date(source.last_sync_at).toLocaleTimeString("zh-CN")}` : "正在同步"
    : "飞书未连接，显示已保存事项";
  return <PriorityBrief {...{ compact, home, version, load, change, sync, onExpand, onChat }} />;
}
