import { tr } from "@life-agent/language/locale";
import { outsideKey } from "./agents";
import { RUNTIME_LABEL } from "./task";
import { richPreview } from "../packages/richtext";
import { isAutomaticSession, type SessionOrigin } from "../packages/origin";
import type { OutsideSession, Task } from "../types";
import type { Activity } from "../packages/inbox/activity";

// Surface real session updates only. An idle task with no reply, or an
// imported archive, should not fabricate a notification.
export function workMessages(tasks: Task[], outside: (OutsideSession & SessionOrigin)[]): Activity[] {
  const items: Activity[] = [];
  for (const t of tasks) {
    const kind = t.pending_approvals || t.status === "waiting_approval" ? "approval" :
      t.status === "failed" ? "failed" : t.team?.phase === "plan_ready" ? "plan" :
      t.status === "queued" || t.status === "running" ? "running" :
      t.status === "idle" && t.result?.trim() ? "reply" : null;
    if (!kind || t.team?.retired) continue;
    const summary = kind === "failed" ? t.error : kind === "reply" ? t.result : t.activity;
    items.push({ id: t.id, source: [t.team?.role === "main" ? tr("小刺") : t.agent, RUNTIME_LABEL[t.runtime], t.workspace].filter(Boolean).join(" · "),
      title: t.title || tr("未命名会话"), time: t.updated_at, kind, automatic: isAutomaticSession(t), summary: summary?.slice(0, 160),
      preview: kind === "reply" && summary ? richPreview(summary) : undefined });
  }
  for (const o of outside) {
    if (o.mirrored) continue;
    const kind = o.state === "needs" || o.control?.pending?.length ? "question" : o.state === "working" ? "running" :
      o.state === "idle" && o.last_text?.trim() ? "reply" : null;
    if (!kind) continue;
    items.push({ id: outsideKey(o), title: o.title || tr("原窗口会话"), time: o.updated_at, kind, automatic: o.automatic,
      summary: (kind === "reply" ? o.last_text : o.activity)?.slice(0, 160),
      preview: kind === "reply" && o.last_text ? richPreview(o.last_text) : undefined,
      source: [RUNTIME_LABEL[o.runtime], o.where].filter(Boolean).join(" · ") });
  }
  return items;
}
