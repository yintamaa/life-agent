// One in-memory draft per host-supplied destination. Never replay a send on mount.
export type Outgoing = { key: string; text: string; quote?: string; receipt?: string; error?: string };
export type UncertainKind = "timeout504" | "network" | "inflight409";
export type SendErrorKind = "" | "definite" | "unsupported" | "conflict" | UncertainKind;
export type UncertainSend<Q> = {
  kind: UncertainKind;
  key: string;
  signature: string;
  text: string;
  quote?: Q;
  quoteSummary?: string;
  error: string;
};
type Draft<Q> = {
  text: string;
  quote?: Q;
  busy: boolean;
  error: string;
  errorKind: SendErrorKind;
  outgoing: Outgoing[];
  uncertain: UncertainSend<Q>[];
};
type FinishMeta = {
  kind?: SendErrorKind;
  quoteSummary?: string;
};

const MAX_PENDING_KEYS = 20;

export function createReplyDrafts<Q>() {
  const empty: Draft<Q> = { text: "", busy: false, error: "", errorKind: "", outgoing: [], uncertain: [] };
  const drafts = new Map<string, ReturnType<typeof create>>();
  function create(id: string) {
    let state: Draft<Q> = empty;
    let revision = 0;
    const pendingKeys = new Map<string, string>();
    const listeners = new Set<() => void>();
    function rememberKey(signature: string, key: string) {
      pendingKeys.delete(signature);
      pendingKeys.set(signature, key);
      while (pendingKeys.size > MAX_PENDING_KEYS) {
        const oldest = pendingKeys.keys().next().value;
        if (oldest === undefined) break;
        pendingKeys.delete(oldest);
      }
    }
    function prune() {
      if (listeners.size || state.busy || drafts.get(id) !== store) return;
      if (!state.text.trim()) {
        state = {
          ...empty,
          outgoing: state.outgoing.filter(item => item.error),
          uncertain: state.uncertain,
        };
      }
      if (!state.text && !state.outgoing.length && !state.uncertain.length) drafts.delete(id);
    }
    function update(next: Draft<Q>) {
      state = next;
      listeners.forEach(listener => listener());
      prune();
    }
    function upsertUncertain(list: UncertainSend<Q>[], entry: UncertainSend<Q>) {
      return [...list.filter(item => item.signature !== entry.signature), entry];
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
        update({ ...state, text, quote, error: "", errorKind: "" });
      },
      clearError() {
        if (!state.error && !state.errorKind) return;
        update({ ...state, error: "", errorKind: "" });
      },
      dismissUncertain(signature: string) {
        const target = state.uncertain.find(item => item.signature === signature);
        if (!target) return;
        pendingKeys.delete(signature);
        update({
          ...state,
          uncertain: state.uncertain.filter(item => item.signature !== signature),
          error: state.uncertain.length === 1 ? "" : state.error,
          errorKind: state.uncertain.length === 1 ? "" : state.errorKind,
        });
      },
      begin(signature: string, newKey: () => string, instant: boolean) {
        if (state.busy || !state.text.trim()) return;
        const original = state;
        const submitted = revision;
        const text = state.text.trim();
        const quote = state.quote;
        const key = pendingKeys.get(signature) ?? newKey();
        rememberKey(signature, key);
        const pending: Draft<Q> = {
          ...(instant ? empty : state),
          busy: true,
          error: "",
          errorKind: "",
          outgoing: state.outgoing,
          uncertain: state.uncertain,
        };
        update(pending);
        return {
          key,
          finish(error = "", uncertain = false, meta?: FinishMeta) {
            const kind: SendErrorKind = meta?.kind ?? (error ? (uncertain ? "network" : "definite") : "");
            if (!uncertain || kind === "timeout504") {
              pendingKeys.delete(signature);
            } else {
              rememberKey(signature, key);
            }
            const nextUncertain = !error
              ? state.uncertain.filter(item => item.signature !== signature)
              : uncertain && (kind === "timeout504" || kind === "network" || kind === "inflight409")
              ? upsertUncertain(state.uncertain, {
                  kind,
                  key,
                  signature,
                  text,
                  quote,
                  quoteSummary: meta?.quoteSummary,
                  error,
                })
              : state.uncertain.filter(item => item.signature !== signature);
            // Typing (including typing then clearing) supersedes the submitted draft.
            const edited = revision !== submitted;
            const next = edited ? state : error ? original : empty;
            update({
              ...next,
              outgoing: state.outgoing,
              uncertain: nextUncertain,
              busy: false,
              error: edited ? "" : error,
              errorKind: edited ? "" : kind,
            });
          },
        };
      },
      beginUncertain(signature: string, newKey: () => string, freshKey: boolean, composerMatches?: boolean) {
        if (state.busy) return;
        const item = state.uncertain.find(entry => entry.signature === signature);
        if (!item) return;
        const key = freshKey ? newKey() : (pendingKeys.get(signature) ?? item.key);
        if (freshKey) pendingKeys.delete(signature);
        else rememberKey(signature, key);
        const submitted = revision;
        const matchesComposer = composerMatches ?? (state.text.trim() === item.text && state.quote === item.quote);
        update({ ...state, busy: true, error: "", errorKind: "" });
        return {
          key,
          item,
          finish(error = "", uncertain = false, meta?: FinishMeta) {
            const kind: SendErrorKind = meta?.kind ?? (error ? (uncertain ? "network" : "definite") : "");
            if (!uncertain || kind === "timeout504") {
              pendingKeys.delete(signature);
            } else {
              rememberKey(signature, key);
            }
            const nextUncertain = !error
              ? state.uncertain.filter(entry => entry.signature !== signature)
              : uncertain && (kind === "timeout504" || kind === "network" || kind === "inflight409")
              ? upsertUncertain(state.uncertain, {
                  ...item,
                  kind,
                  key,
                  error,
                })
              : state.uncertain.filter(entry => entry.signature !== signature);
            const edited = revision !== submitted;
            const clearDraft = !error && matchesComposer && !edited;
            update({
              ...state,
              text: clearDraft ? "" : state.text,
              quote: clearDraft ? undefined : state.quote,
              uncertain: nextUncertain,
              busy: false,
              error: edited ? "" : error,
              errorKind: edited ? "" : kind,
            });
          },
        };
      },
    };
    return store;
  }
  return (id: string) => drafts.get(id) ?? create(id);
}
