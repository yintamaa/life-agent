import { collect, writePersonal } from "./PersonalPage";
import { useCallback, useState } from "react";
import { InboxTriage } from "./InboxTriage";
import { isMock, postJSON, req } from "../api";
import { DailyReminder, PriorityBrief, reminderSeen, type Action, type Brief, type Item, type Reminder } from "../packages/priority";
import { messageSummary, messageText } from "../packages/message-display";
import type { Source } from "../types";

const admin = { "X-Lifeagent-Admin": "1" };
const change = async ({ personal, ...action }: Action) => {
  if (personal) {
    await writePersonal({ id: action.id, revision: action.revision, title: personal.title, due: personal.day || "", done: action.state === "done" });
    return;
  }
  await postJSON<void>("/api/priorities", action, admin);
};
const setCapture = (enabled: boolean) => postJSON<void>("/api/priorities/capture", { enabled }, admin);
const reminderKey = "life-agent.last-brief";
let viewed = "";
const seen = (day: string, attentionAt?: number) => {
  if (reminderSeen(viewed, day, attentionAt)) return true;
  try { return reminderSeen(localStorage.getItem(reminderKey) ?? "", day, attentionAt); }
  catch { return false; }
};
const dismiss = (day: string, at?: number) => {
  if (at && seen(day, at)) return;
  viewed = at ? `${day}@${at}` : day;
  try { localStorage.setItem(reminderKey, viewed); } catch {}
};
const loadReminder = () => req<Reminder>("/api/priorities?view=reminder");

export function WorkdayReminder({ open }: { open: () => void }) {
  return isMock() ? null : <DailyReminder load={loadReminder} seen={seen} dismiss={dismiss} open={open}/>;
}

export function InboxPriorities({ sources, filters, compact = false, home, version = 0, onExpand, onChat, onBrief, onDelegate, onPersonal, sourceStatus }: {
  sources: Source[]; filters?: string[]; compact?: boolean; home?: boolean; version?: number;
  onExpand?: () => void; onChat: (id: string) => void;
  onPersonal?: (id: string) => void;
  onBrief?: (brief: Brief) => void; onDelegate?: (item: Item) => void; sourceStatus?: string;
}) {
  const [revision, setRevision] = useState(0);
  const updated = useCallback((brief: Brief) => {
    if (home && brief.today && brief.items.some(item => item.state === "open") && !document.hidden) dismiss(brief.today, brief.now);
    onBrief?.(brief);
  }, [home, onBrief]);
  const source = sources.find(entry => entry.id === "extension:larkx:larkx");
  const load = useCallback(async () => {
    const brief = await req<Brief>(home ? "/api/priorities?view=today" : "/api/priorities");
    const items = (brief.items ?? []).filter(item => !filters?.length || filters.includes(item.source || "extension:larkx:larkx"));
    return { ...brief, items: items.map(item => item.personal || (item.source && item.source !== "extension:larkx:larkx") ? item : {
      ...item, title: messageSummary(item.title), text: messageText(item.text),
    }) };
  }, [home, filters]);
  if (isMock()) return home ? <section className="priority priority-home" aria-label="今日重点">
    <h3>今日重点</h3><p>示例模式不读取飞书消息</p>
  </section> : null;
  const last = source?.last_sync_at ? new Date(source.last_sync_at) : null;
  const synced = last && `飞书上次同步 ${last.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
  const status = sourceStatus || (!source || source.state === "ok" ? "" : source.state === "syncing" ? "飞书正在同步" : "飞书未连接，显示已保存事项");
  const sync = [status, synced].filter(Boolean).join(" · ") || (sources.length ? "已接入的聊天" : "尚未连接消息来源");
  const settings = home && source && <InboxTriage onChange={() => setRevision(value => value + 1)} />;
  return <PriorityBrief key={JSON.stringify(filters)} onCollect={item => collect("message:" + item.id, item.title, item.conversation, item.chat, item.due, item.day)}
    {...{ compact, home, load, change, sync, onExpand, onChat, onDelegate, onPersonal, settings, setCapture }} onBrief={updated} version={version + revision} />;
}
