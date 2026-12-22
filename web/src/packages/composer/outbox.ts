// A tab-scoped draft. The host owns routing and transport. Nothing is serialized.
export type Attachment = { url: string; size: number };
export type Ticket = { key: string; action: string; revision: number; target?: string };
type Snapshot = {
  text: string; images: Attachment[]; skill: string; revision: number;
  pending?: Ticket; unknown?: Ticket; conflict?: boolean; explicitOnly?: boolean;
};
export function createOutbox() {
  let state: Snapshot = { text: "", images: [], skill: "", revision: 0 };
  // Starting an image read advances revision even if the file later fails.
  let lastContentEdit = 0;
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
      const revision = state.revision + 1;
      const changed = (patch.text !== undefined && patch.text !== state.text) ||
        (patch.skill !== undefined && patch.skill !== state.skill) ||
        (patch.images !== undefined && patch.images !== state.images);
      if (changed) lastContentEdit = revision;
      update({ ...patch, revision, explicitOnly: !changed && state.explicitOnly });
    },
    acknowledge() {
      if (!state.pending && state.unknown) {
        update({ explicitOnly: lastContentEdit <= state.unknown.revision, unknown: undefined, conflict: false });
      }
    },
    begin(action: string, newKey: () => string, target?: string): Ticket | undefined {
      if (state.pending || state.conflict) return;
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
        ...(clear ? { explicitOnly: false, text: "", images: [], skill: "", revision: state.revision + 1 } : {}),
      });
    },
  };
}
