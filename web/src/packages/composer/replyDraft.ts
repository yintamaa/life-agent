// One in-memory draft per host-supplied destination. Never replay a send on mount.
export type Outgoing = { key: string; text: string; quote?: string; receipt?: string; error?: string };
export type UncertainSend<Q> = {
  key: string;
  signature: string;
  text: string;
  quote?: Q;
  error: string;
  baseline?: string;
};
export type BeginOptions<Q> = {
  guardUncertain?: boolean;
  text?: string;
  quote?: Q;
  baseline?: string;
};
type Draft<Q> = {
  text: string;
  quote?: Q;
  busy: boolean;
  error: string;
  outgoing: Outgoing[];
  uncertain?: UncertainSend<Q>;
};
const empty: Draft<never> = { text: "", busy: false, error: "", outgoing: [] };

export function createReplyDrafts<Q>() {
  const drafts = new Map<string, ReturnType<typeof create>>();
  function create(id: string) {
    let state: Draft<Q> = empty as Draft<Q>;
    let revision = 0;
    let retry: { signature: string; key: string } | undefined;
    const listeners = new Set<() => void>();
    function prune() {
      if (listeners.size || state.busy || drafts.get(id) !== store) return;
      if (!state.text.trim()) {
        state = { ...(empty as Draft<Q>), outgoing: state.outgoing.filter(item => item.error), uncertain: state.uncertain };
      }
      if (!state.text && !state.outgoing.length && !state.uncertain) drafts.delete(id);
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
        // Preserve any unresolved uncertain send so editing cannot silently bypass it.
        update({ ...state, text, quote, error: "" });
      },
      acknowledge() {
        if (state.busy) return;
        retry = undefined;
        if (!state.uncertain && !state.error) return;
        update({ ...state, uncertain: undefined, error: "" });
      },
      begin(signature: string, newKey: () => string, instant: boolean, options?: BeginOptions<Q>) {
        if (state.busy || !state.text.trim()) return;
        if (options?.guardUncertain && state.uncertain) return;
        const original = state;
        const submitted = revision;
        const payloadText = options?.text ?? state.text.trim();
        const payloadQuote = options && "quote" in options ? options.quote : state.quote;
        const baseline = options?.baseline;
        if (retry?.signature !== signature) retry = { signature, key: newKey() };
        const key = retry.key;
        const pending: Draft<Q> = {
          ...(instant ? (empty as Draft<Q>) : state),
          busy: true,
          error: "",
          outgoing: state.outgoing,
          uncertain: undefined,
        };
        update(pending);
        return {
          key,
          finish(error = "", uncertain = false) {
            if (!uncertain) retry = undefined;
            // Typing (including typing then clearing) supersedes the submitted draft.
            const edited = revision !== submitted;
            const nextUncertain = uncertain
              ? { key, signature, text: payloadText, quote: payloadQuote, error, baseline }
              : undefined;
            const next = edited ? state : error ? original : (empty as Draft<Q>);
            update({
              ...next,
              outgoing: state.outgoing,
              busy: false,
              error: error || "",
              uncertain: nextUncertain,
            });
          },
        };
      },
      retryUncertain(instant: boolean) {
        const target = state.uncertain;
        if (state.busy || !target) return;
        const original = state;
        const submitted = revision;
        const matchesDraft = state.text.trim() === target.text && state.quote === target.quote;
        retry = { signature: target.signature, key: target.key };
        const pending: Draft<Q> = {
          ...(instant && matchesDraft ? (empty as Draft<Q>) : state),
          busy: true,
          error: "",
          outgoing: state.outgoing,
          uncertain: target,
        };
        update(pending);
        return {
          key: target.key,
          signature: target.signature,
          text: target.text,
          quote: target.quote,
          finish(error = "", uncertain = false) {
            if (!uncertain) retry = undefined;
            const edited = revision !== submitted || !matchesDraft;
            const nextUncertain = uncertain ? { ...target, error } : undefined;
            const next = edited ? state : error ? original : (empty as Draft<Q>);
            update({
              ...next,
              outgoing: state.outgoing,
              busy: false,
              error: error || "",
              uncertain: nextUncertain,
            });
          },
        };
      },
    };
    return store;
  }
  return (id: string) => drafts.get(id) ?? create(id);
}
