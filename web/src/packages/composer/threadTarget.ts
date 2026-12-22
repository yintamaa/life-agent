// Framework-independent message thread locating, send-gate, and list focus helpers.

export type TargetState = "idle" | "waiting" | "found" | "load_more" | "missing";

export function resolveMessageTarget(
  targetId: string | undefined,
  loadedIds: ReadonlySet<string>,
  state: { loading: boolean; error: boolean; hasMore: boolean; paging: boolean },
): TargetState {
  if (!targetId) return "idle";
  if (loadedIds.has(targetId)) return "found";
  if (state.loading || state.paging || state.error) return "waiting";
  return state.hasMore ? "load_more" : "missing";
}

export type SendGateReason =
  | "ok"
  | "disabled"
  | "loading_or_error"
  | "uncertain"
  | "review"
  | "busy"
  | "empty";

export function evaluateSendGate(state: {
  canSend: boolean;
  initialBlocked: boolean;
  hasUncertain: boolean;
  hasReview: boolean;
  busy: boolean;
  text: string;
}): { allowed: boolean; reason: SendGateReason } {
  if (!state.canSend) return { allowed: false, reason: "disabled" };
  if (state.busy) return { allowed: false, reason: "busy" };
  if (state.hasUncertain) return { allowed: false, reason: "uncertain" };
  if (state.initialBlocked) return { allowed: false, reason: "loading_or_error" };
  if (state.hasReview) return { allowed: false, reason: "review" };
  if (!state.text.trim()) return { allowed: false, reason: "empty" };
  return { allowed: true, reason: "ok" };
}

export function pickReturnFocusId(ids: readonly string[], previousId?: string): string | undefined {
  if (previousId && ids.includes(previousId)) return previousId;
  return ids[0];
}
