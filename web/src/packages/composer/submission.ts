// One synchronous lock per destination, independent receipts per entry.
// The host owns drafts and transport. Failed requests are never replayed.
export function createSubmissionGroup() {
  const listeners = new Set<() => void>();
  let pending = false;
  function publish(value: boolean) {
    pending = value;
    listeners.forEach(notify => notify());
  }
  return function entry() {
    let receipt = { accepted: false, error: "" };
    return {
      pending: () => pending,
      snapshot: () => receipt,
      subscribe(notify: () => void) {
        listeners.add(notify);
        return () => { listeners.delete(notify); };
      },
      dismiss() {
        if (!receipt.error && !receipt.accepted) return;
        receipt = { accepted: false, error: "" };
        publish(pending);
      },
      async run<T>(request: () => Promise<T>, accepted: (result: T) => void) {
        if (pending) return;
        receipt = { accepted: false, error: "" };
        publish(true);
        let result: T;
        try {
          result = await request();
        } catch (reason) {
          receipt = { accepted: false, error: reason instanceof Error && reason.message || "发送未确认" };
          publish(false);
          return;
        }
        receipt = { accepted: true, error: "" };
        publish(false);
        accepted(result);
      },
    };
  };
}
