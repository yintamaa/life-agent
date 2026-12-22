// Tab-scoped delivery and receipt state keyed by host-supplied destination.
// The host owns transport, routing, and confirmation. Nothing is persisted or replayed on mount.
export type DeliveryTicket = {
  key?: string;
  text: string;
  revision: number;
  target?: string;
  idempotent: boolean;
};

export type DeliveryState = {
  text: string;
  revision: number;
  pending?: DeliveryTicket;
  unknown?: DeliveryTicket;
  conflict: boolean;
  sent: boolean;
  sentText?: string;
  resultRef?: string;
  error: string;
};

export type DeliveryOutcome = "ok" | "rejected" | "unknown" | "conflict";

export type DeliveryBeginOptions = {
  text?: string;
  target?: string;
  newKey?: () => string;
  retryUnknown?: boolean;
};

export type DeliveryFinishOptions = {
  error?: string;
  markSent?: boolean;
  clearOnOk?: boolean;
  resultRef?: string;
};

export type DeliveryChannel = {
  snapshot: () => DeliveryState;
  subscribe: (listener: () => void) => () => void;
  edit: (text: string) => void;
  reopen: () => void;
  begin: (options?: DeliveryBeginOptions) => DeliveryTicket | undefined;
  finish: (ticket: DeliveryTicket, outcome: DeliveryOutcome, options?: DeliveryFinishOptions) => void;
  acknowledge: () => void;
  clearError: () => void;
  clearResult: () => void;
};

export function createDeliveryStore() {
  const channels = new Map<string, DeliveryChannel>();

  function create(id: string, initialText: string): DeliveryChannel {
    let state: DeliveryState = {
      text: initialText,
      revision: 0,
      conflict: false,
      sent: false,
      error: "",
    };
    const listeners = new Set<() => void>();

    function isDefault() {
      return !state.pending && !state.unknown && !state.conflict && !state.sent &&
        !state.error && !state.resultRef && state.revision === 0 && state.text === initialText;
    }

    function prune() {
      if (!listeners.size && channels.get(id) === channel && isDefault()) {
        channels.delete(id);
      }
    }

    function update(patch: Partial<DeliveryState>) {
      state = { ...state, ...patch };
      if (!isDefault() || listeners.size) channels.set(id, channel);
      listeners.forEach(listener => listener());
      prune();
    }

    const channel: DeliveryChannel = {
      snapshot: () => state,
      subscribe(listener) {
        channels.set(id, channel);
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          prune();
        };
      },
      edit(text) {
        if (state.pending || state.sent) return;
        update({ text, revision: state.revision + 1, error: state.unknown ? state.error : "" });
      },
      reopen() {
        if (state.pending || !state.sent) return;
        update({ sent: false, sentText: undefined, resultRef: undefined, error: "", revision: state.revision + 1 });
      },
      begin(options = {}) {
        if (state.pending || state.sent || state.conflict) return;
        if (state.unknown) {
          const prev = state.unknown;
          const canRetry = options.retryUnknown === true && prev.idempotent &&
            prev.revision === state.revision && prev.target === options.target;
          if (!canRetry) return;
          update({ pending: prev, unknown: undefined, error: "" });
          return prev;
        }
        const text = (options.text ?? state.text).trim();
        if (!text) return;
        const ticket: DeliveryTicket = {
          key: options.newKey?.(),
          text,
          revision: state.revision,
          target: options.target,
          idempotent: !!options.newKey,
        };
        update({ pending: ticket, error: "", resultRef: undefined });
        return ticket;
      },
      finish(ticket, outcome, options = {}) {
        if (state.pending !== ticket) return;
        const unchanged = state.revision === ticket.revision;
        if (outcome === "ok") {
          if (options.markSent) {
            update({
              pending: undefined, unknown: undefined, conflict: false, error: "",
              sent: true, sentText: ticket.text, resultRef: options.resultRef,
            });
            return;
          }
          const shouldClear = options.clearOnOk !== false && unchanged;
          update({
            pending: undefined, unknown: undefined, conflict: false, error: "",
            resultRef: options.resultRef,
            ...(shouldClear ? { text: "", revision: state.revision + 1 } : {}),
          });
          return;
        }
        if (outcome === "rejected") {
          update({
            pending: undefined, unknown: undefined, conflict: false,
            error: options.error ?? "发送失败",
          });
          return;
        }
        update({
          pending: undefined,
          unknown: ticket,
          conflict: outcome === "conflict",
          error: options.error ?? "",
        });
      },
      acknowledge() {
        if (state.pending || (!state.unknown && !state.conflict && !state.error)) return;
        update({ unknown: undefined, conflict: false, error: "" });
      },
      clearError() {
        if (state.pending || state.unknown || !state.error) return;
        update({ error: "" });
      },
      clearResult() {
        if (!state.resultRef) return;
        update({ resultRef: undefined });
      },
    };

    return channel;
  }

  return (id: string, initialText = "") => channels.get(id) ?? create(id, initialText);
}
