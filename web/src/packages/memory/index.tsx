import { useState } from "react";
import "./memory.css";

export type Receipt = {
  action: "saved" | "replaced" | "unchanged" | "forgotten" | "ambiguous" | "missing" | "paused" | "failed";
  id?: string; updated?: number; project?: string; shared?: boolean; replaced_id?: string;
};
export type Reference = { id: string; updated: number; title?: string; project?: string };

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
    return { ...event, payload: { ...event.payload, memory_changed: true,
      included: included?.map(item => retired.has(item.id) ? { ...item, title: undefined } : item) } };
  });
}

export function audience(item: Pick<Receipt, "project" | "shared">) {
  return item.shared ? "项目 " + item.project : item.project ? "仅小刺 · #" + item.project : "仅小刺";
}

export function MemoryReceipt({ receipt, changed, undo, href }: {
  receipt?: Receipt; changed?: boolean; undo: (id: string, updated: number) => Promise<void>; href: string;
}) {
  const [state, set] = useState<"ready" | "working" | "done">("ready");
  const [error, fail] = useState("");
  if (!receipt || receipt.action === "unchanged") return null;
  const { action, id, updated } = receipt;
  const active = action === "saved" || action === "replaced";
  const labels = {
    saved: "已记住", replaced: "已更新记忆", forgotten: "已移入归档", ambiguous: "匹配到多条记忆，未改动",
    missing: "没找到匹配的自动记忆", paused: "自动记忆已暂停", failed: "未能保存记忆",
  };
  const label = state === "done" ? "已撤销" : active && changed ? "这条记忆已变更" : labels[action];
  return <div className="memory-receipt">
    <a href={href}>{label}{(active || action === "forgotten") && " · " + audience(receipt)}</a>
    {active && id && updated && !changed && state !== "done" &&
      <button type="button" disabled={state === "working"} onClick={async () => {
        set("working"); fail("");
        try { await undo(id, updated); set("done"); }
        catch (e) { fail((e as Error).message); set("ready"); }
      }}>{state === "working" ? "撤销中…" : "撤销"}</button>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function MemoryContext({ items }: { items?: Reference[] }) {
  if (!items?.length) return null;
  return <details className="memory-context">
    <summary>本轮附带 {items.length} 条记忆</summary>
    <ul>{items.map(item => <li key={item.id}>
      {item.project && <b>#{item.project} · </b>}{item.title || "原版本已变更或移除"}
    </li>)}</ul>
    <small>列出加入本轮输入的内容。模型可能只采用其中一部分。</small>
  </details>;
}

export function LearningSwitch({ enabled, busy, change }: {enabled: boolean; busy: boolean; change: (on: boolean) => void}) {
  return <div className="memory-mode">
    <div><strong>自动记忆</strong>
      <p>{enabled ? "小刺记住你的长期偏好。普通会话里的约定只在同一工作区使用，随时可撤销。" :
        "已暂停学习和复盘。原有记忆仍可引用，恢复后跳过暂停期间的消息。"}</p>
    </div>
    <button className="btn btn-ghost btn-sm" type="button" role="switch" aria-label="自动记忆"
      aria-checked={enabled} disabled={busy} onClick={() => change(!enabled)}>
      <span aria-hidden="true"/>{enabled ? "已开启" : "已暂停"}
    </button>
  </div>;
}
