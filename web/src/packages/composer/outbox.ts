// The host can restore text, never a ticket, connection, image or selected skill.
export type Attachment = { url: string; size: number };
export type Ticket = { key: string; action: string; revision: number; target?: string };
type Snapshot = {
  text: string; images: Attachment[]; skill: string; revision: number;
  pending?: Ticket; unknown?: Ticket; conflict?: boolean; review?: boolean;
};
export function createOutbox(text = "", review = false) {
  let state: Snapshot = { text, images: [], skill: "", revision: 0, review };
  const listeners = new Set<() => void>();
  function update(patch: Partial<Snapshot>) {
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  }
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    edit(patch: Partial<Pick<Snapshot, "text" | "images" | "skill">>) {
      update({ ...patch, revision: state.revision + 1 });
    },
    acknowledge() { if (!state.pending) update({ unknown: undefined, conflict: false, review: false }); },
    begin(action: string, newKey: () => string, target?: string): Ticket | undefined {
      if (state.pending || state.conflict || state.review) return;
      const previous = state.unknown;
      if (previous && (previous.target !== target || previous.action !== action || previous.revision !== state.revision)) return;
      const ticket = previous ?? { key: newKey(), action, target, revision: state.revision };
      update({ pending: ticket, unknown: undefined });
      return ticket;
    },
    finish(ticket: Ticket, result: "ok" | "unknown" | "rejected" | "conflict") {
      if (state.pending !== ticket) return;
      const clear = result === "ok" && state.revision === ticket.revision;
      update({
        pending: undefined, unknown: result === "unknown" || result === "conflict" ? ticket : undefined,
        conflict: result === "conflict",
        ...(clear ? { text: "", images: [], skill: "", revision: state.revision + 1 } : {}),
      });
    },
  };
}
