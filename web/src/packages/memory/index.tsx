import { tr } from "@life-agent/language/locale";
import { useState } from "react";
import "./memory.css";

export type Receipt = {
  action: "inferred" | "saved" | "replaced" | "unchanged" | "forgotten" | "ambiguous" | "missing" | "paused" | "failed";
  id?: string; updated?: number; project?: string; shared?: boolean; replaced_id?: string; with_question?: boolean;
};
export type Reference = {
  id: string; updated: number; title?: string; project?: string; linked?: boolean;
  reason?: "match" | "project" | "default" | "product" | "delivery";
};
export type Activity = { updated: number; task: string; at: number; count: number; reply?: number; reason?: Reference["reason"] };

function reasonLabel(reason: Reference["reason"]) {
  const reasons = { project: tr("当前项目"), match: tr("内容相关"), product: tr("产品体验"), delivery: tr("交付进展"), default: tr("常用背景") };
  return reason && Object.prototype.hasOwnProperty.call(reasons, reason) ? reasons[reason] : "";
}

export function memoryHref(root: string, item?: { id?: string; updated?: number }) {
  if (!item?.id || !item.updated) return root;
  return root + "?" + new URLSearchParams({ item: item.id, v: String(item.updated) });
}

export function PreferenceLink({ count, href }: { count?: number; href: string }) {
  if (!count || count < 1) return null;
  return <a className="memory-personal" href={href} aria-label={tr("我的偏好，共 {0} 条", count)}>
    <span>{tr("我的偏好")}</span><b>{count}</b>
  </a>;
}

export function MemoryActivity({ usage, updated, href, stamp }: {
  usage?: Activity; updated?: number; href: (id: string, seq?: number) => string; stamp: (at: number) => string;
}) {
  if (!updated || updated !== usage?.updated || usage.count < 1 || !usage.task) return null;
  const reply = usage.reply && usage.reply > 0 && Number.isSafeInteger(usage.reply) ? usage.reply : undefined;
  const reason = reasonLabel(usage.reason);
  return <div className="memory-activity">
    <span>{tr("7 天内附带 {0} 次", usage.count)}</span>
    <a href={href(usage.task, reply)}>{reply ? tr("查看当时的答复") : tr("查看最近的对话")}</a>
    <span>{reason && reason + " · "}{stamp(usage.at)}</span>
  </div>;
}

// New events arrive incrementally. Retire stale actions and titles even
// when the original item is still mounted on the same timeline.
export function appendMemoryEvents<T extends { payload: {
  memory?: Receipt; memory_changed?: boolean; included?: Reference[];
} }>(previous: T[], incoming: T[]): T[] {
  const retired = new Set(incoming.map(e => e.payload.memory?.replaced_id).filter(Boolean));
  const all = [...previous, ...incoming];
  if (!retired.size) return all;
  return all.map(event => {
    const { memory, included } = event.payload;
    if (!retired.has(memory?.id) && !included?.some(item => retired.has(item.id))) return event;
    if (memory?.action === "forgotten" && memory.replaced_id === memory.id) return event;
    return { ...event, payload: { ...event.payload, memory_changed: true,
      included: included?.map(item => retired.has(item.id) ? { ...item, title: undefined } : item) } };
  });
}

// Acknowledgements of a handled preference do not need a second save
// action. Preserve it for regular results, tool work and mixed/queued turns.
export function memoryReplies(events: ReadonlyArray<{
  type: string; seq: number; payload: { memory?: Receipt; queued?: boolean; mode?: string; text?: string };
}>) {
  const handled = new Set<number>();
  let preference = false;
  for (const { type, seq, payload } of events) {
    if (type === "user") {
      preference = !payload.mode && !payload.queued && !payload.memory?.with_question &&
        ["saved", "replaced", "forgotten", "inferred", "unchanged"].includes(payload.memory?.action ?? "");
    } else if (type === "result") {
      if (preference && (payload.text?.length ?? 0) <= 160) handled.add(seq);
      preference = false;
    } else if (type === "tool" || type === "error" || type === "approval") {
      preference = false;
    }
  }
  return handled;
}

export function memoryError(e: unknown) {
  const message = e instanceof Error ? e.message : "";
  switch (message) {
    case "403": return tr("当前连接无权修改记忆，原内容未变。请在有权限的工作台重试。");
    case "404": return tr("当前工作台不支持此操作，请更新后重试。");
    case "503": return tr("记忆服务暂不可用，请稍后重试。");
    default: return message || tr("记忆更新失败，请刷新后重试。");
  }
}

export function audience(item: Pick<Receipt, "project" | "shared">) {
  return item.shared ? tr("项目 {0}", item.project) : item.project ? tr("仅小刺 · #{0}", item.project) : tr("仅小刺");
}

// Only the built-in attribution is UI text. Leave custom sources intact.
export function memorySource(source: string, task: string) {
  if (source === "自动记忆 · " + task) return tr("自动记忆");
  if (source === "三个话题的相同偏好 · " + task) return tr("三个话题的相同偏好");
  if (source === "独立复核通过 · " + task) return tr("独立复核通过");
  return source;
}

export function MemoryReceipt({ receipt, changed, undo, href }: {
  receipt?: Receipt; changed?: boolean; undo: (id: string, updated: number, restore: boolean) => Promise<void>; href: string;
}) {
  const [state, set] = useState<"ready" | "working" | "done">("ready");
  const [error, fail] = useState("");
  if (!receipt || receipt.action === "unchanged") return null;
  const { action, id, updated } = receipt;
  const active = action === "inferred" || action === "saved" || action === "replaced";
  const labels = {
    inferred: tr("已从 3 个话题记住偏好"), saved: tr("已记住"), replaced: tr("已更新记忆"), forgotten: tr("已移入归档"), ambiguous: tr("匹配到多条记忆，未改动"),
    missing: tr("没找到匹配的自动记忆"), paused: tr("自动记忆已暂停"), failed: tr("未能保存记忆"),
  };
  const label = state === "done" ? (action === "forgotten" ? tr("已恢复") : tr("已撤销")) : (active || action === "forgotten") && changed ? tr("这条记忆已变更") : labels[action];
  return <div className="memory-receipt">
    <a href={active && !changed && state !== "done" ? memoryHref(href, receipt) : href}>{label}{(active || action === "forgotten") && " · " + audience(receipt)}</a>
    {(active || action === "forgotten") && id && updated && !changed && state !== "done" &&
      <button type="button" disabled={state === "working"} onClick={async () => {
        set("working"); fail("");
        try { await undo(id, updated, action === "forgotten"); set("done"); }
        catch (e) { fail(memoryError(e)); set("ready"); }
      }}>{state === "working" ? tr("撤销中…") : tr("撤销")}</button>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function MemoryContext({ items, href }: { items?: Reference[]; href?: string }) {
  if (!items?.length) return null;
  return <details className="memory-context">
    <summary>{tr("本轮附带 {0} 条记忆", items.length)}</summary>
    <ul>{items.map(item => <li key={item.id}>
      {item.project && <b>#{item.project} · </b>}
      {!item.title ? tr("原版本已变更或移除") : <>
        {href && !item.linked ? <a href={memoryHref(href, item)}>{item.title}</a> : item.title}
        {!item.project && reasonLabel(item.reason) && <span> · {reasonLabel(item.reason)}</span>}
      </>}
    </li>)}</ul>
    <small>{tr("列出加入本轮输入的内容。模型可能只采用其中一部分。")}</small>
  </details>;
}

export function LearningSwitch({ enabled, busy, change }: {enabled: boolean; busy: boolean; change: (on: boolean) => void}) {
  return <div className="memory-mode">
    <div><strong>{tr("自动记忆")}</strong>
      <p>{enabled ? tr("明确的偏好会直接记住。7 天内在 3 个不同话题重复的答复习惯也会生效。小刺和各个工作区分开记。") :
        tr("已暂停学习和复盘。原有记忆仍可引用，恢复后跳过暂停期间的消息。")}</p>
    </div>
    <button className="btn btn-ghost btn-sm" type="button" role="switch" aria-label={tr("自动记忆")}
      aria-checked={enabled} disabled={busy} onClick={() => change(!enabled)}>
      <span aria-hidden="true"/>{enabled ? tr("已开启") : tr("已暂停")}
    </button>
  </div>;
}
