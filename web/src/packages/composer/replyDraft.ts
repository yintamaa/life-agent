// One in-memory draft per host-supplied destination. Never replay a send on mount.
export type Outgoing = { key: string; text: string; quote?: string; receipt?: string; error?: string };
type Draft<Q> = { text: string; quote?: Q; busy: boolean; error: string; outgoing: Outgoing[] };
const empty = { text: "", busy: false, error: "", outgoing: [] };

export function createReplyDrafts<Q>() {
  const drafts = new Map<string, ReturnType<typeof create>>();
  function create(id: string) {
    let state: Draft<Q> = empty;
    let revision = 0;
    let retry: { signature: string; key: string } | undefined;
    const listeners = new Set<() => void>();
    function prune() {
      if (listeners.size || state.busy || drafts.get(id) !== store) return;
      if (!state.text.trim()) state = { ...empty, outgoing: state.outgoing.filter(item => item.error) };
      if (!state.text && !state.outgoing.length) drafts.delete(id);
    }
    function update(next: Draft<Q>) {
      state = next;
      listeners.forEach(listener => listener());
      prune();
    }
    const store = {
      snapshot: () => state,
      subscribe(listener: () => void) {
        drafts.set(id, store);
        listeners.add(listener);
        return () => { listeners.delete(listener); prune(); };
      },
      setOutgoing(change: (items: Outgoing[]) => Outgoing[]) {
        update({ ...state, outgoing: change(state.outgoing) });
      },
      edit(text: string, quote?: Q) {
        revision++;
        update({ ...state, text, quote, error: "" });
      },
      begin(signature: string, newKey: () => string, instant: boolean) {
        if (state.busy || !state.text.trim()) return;
        const original = state;
        const submitted = revision;
        if (retry?.signature !== signature) retry = { signature, key: newKey() };
        const pending = { ...(instant ? empty : state), busy: true, error: "", outgoing: state.outgoing };
        update(pending);
        return {
          key: retry.key,
          finish(error = "", uncertain = false) {
            if (!uncertain) retry = undefined;
            // Typing (including typing then clearing) supersedes the submitted draft.
            const edited = revision !== submitted;
            const next = edited ? state : error ? original : empty;
            update({ ...next, outgoing: state.outgoing, busy: false, error: edited ? "" : error });
          },
        };
      },
    };
    return store;
  }
  return (id: string) => drafts.get(id) ?? create(id);
}
