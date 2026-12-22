export type PendingKind = "approval" | "external_needs" | "note" | "plan" | "summary" | "failed";
export type PendingDestination = "preview" | "session" | "assistant";

export interface PendingItem {
  /** Stable deduplication key (e.g. approval:<id>, external:<key>, note:<id>, failed:<id>). */
  key: string;
  kind: PendingKind;
  title: string;
  badge: string;
  /** Session identity clues: project · runtime · location/node. */
  context: string;
  /** Decision clue: command, reason, activity, or first-line error. */
  detail: string;
  destination: PendingDestination;
  actionLabel: string;
  time: string;
  sessionId?: string;
}

export interface ActiveWorkItem {
  id: string;
  title: string;
  activity: string;
  context: string;
  time: string;
  state: string;
  destination: "preview" | "session";
  actionLabel: string;
}

export function dedupePendingItems<T extends { key: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    out.push(item);
  }
  return out;
}

export function countWaitingSessions(items: readonly Pick<PendingItem, "key" | "sessionId">[]): number {
  const ids = new Set<string>();
  for (const item of items) {
    ids.add(item.sessionId || item.key);
  }
  return ids.size;
}

export function firstLine(text?: string | null): string {
  if (!text) return "";
  return text.split(/\r?\n/).map(s => s.trim()).find(Boolean) ?? "";
}
