import { tr } from "@life-agent/language/locale";

export type ItemRef = { id: string; personal?: boolean; revision: number };
export type Handoff = {
  task: string; request: number; reply?: number; revision: number;
  state: "queued" | "working" | "approval" | "replied" | "check";
};
type Source = ItemRef & { state: string; reason: string; handoff?: Handoff };

export function reference({ id, revision, personal }: ItemRef): ItemRef {
  return { id, revision, personal };
}

export const sameItem = (a: ItemRef, b: ItemRef) => a.id === b.id && !!a.personal === !!b.personal;
export function mayDelegate(item: Source) {
  const h = item.handoff;
  return item.state === "open" && item.reason !== "对方已撤销" &&
    (!h || (h.state === "replied" && h.revision < item.revision));
}

export function handoffLabel(h: Handoff, revision: number) {
  if (h.revision !== revision) return h.state === "replied" ? tr("查看上次答复") : tr("核对上次委托");
  switch (h.state) {
    case "queued": return tr("已交给小刺，正在排队");
    case "working": return tr("小刺在准备");
    case "replied": return tr("查看小刺答复");
    case "approval": return tr("查看待审批操作");
    default: return tr("核对委托进度");
  }
}

export function handoffCounts(items: readonly Source[]) {
  let preparing = 0, ready = 0;
  for (const item of items) {
    const h = item.handoff;
    if (item.state !== "open" || !h || h.revision !== item.revision || item.reason === "对方已撤销") continue;
    if (h.state === "working" || h.state === "queued") preparing++;
    if (h.state === "replied") ready++;
  }
  return { preparing, ready };
}
