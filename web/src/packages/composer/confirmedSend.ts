// Tab-scoped in-memory state machines for confirmed external message sends
// (attachments and workflow reply approvals). Zero framework or host dependencies.

export type AttachmentKind = "image" | "file";

export type StagedAttachment<F = File> = {
  file: F;
  name: string;
  size: number;
  kind: AttachmentKind;
  key: string;
  fingerprint: string;
  validationError?: string;
};

export type AttachmentStatus = "idle" | "staged" | "sending" | "failed" | "uncertain";

export type AttachmentState<F = File> = {
  staged?: StagedAttachment<F>;
  status: AttachmentStatus;
  error: string;
  errorStatus?: number;
  uncertainUnlocked: boolean;
  modalOpen: boolean;
};

export type AttachmentErrorClass = {
  uncertain: boolean;
  canRefreshFingerprint: boolean;
  invalidPayload: boolean;
};

export function classifyAttachmentError(status?: number): AttachmentErrorClass {
  if (status === 400 || status === 413) {
    return { uncertain: false, canRefreshFingerprint: false, invalidPayload: true };
  }
  if (status === 403 || status === 501) {
    return { uncertain: false, canRefreshFingerprint: status === 403, invalidPayload: false };
  }
  // Network errors, 409, 500, 502, 503, 504: extension may already have delivered.
  return { uncertain: true, canRefreshFingerprint: false, invalidPayload: false };
}

export function classifyWorkflowReplyError(status?: number): { uncertain: boolean; conflict: boolean } {
  if (status === 400 || status === 404 || status === 501) {
    return { uncertain: false, conflict: false };
  }
  if (status === 409) {
    return { uncertain: false, conflict: true };
  }
  return { uncertain: true, conflict: false };
}

export type AttachmentSendGuard = {
  canSend: boolean;
  reason?: "empty" | "sending" | "validation" | "invalid_payload" | "uncertain_locked" | "fingerprint_changed";
};

export function evaluateAttachmentSend<F>(
  state: AttachmentState<F>,
  currentFingerprint: string,
): AttachmentSendGuard {
  const staged = state.staged;
  if (!staged) return { canSend: false, reason: "empty" };
  if (state.status === "sending") return { canSend: false, reason: "sending" };
  if (staged.validationError) return { canSend: false, reason: "validation" };
  if (state.status === "failed" && (state.errorStatus === 400 || state.errorStatus === 413)) {
    return { canSend: false, reason: "invalid_payload" };
  }
  if (state.status === "uncertain") {
    // Larkx attachment client_id hashes (fingerprint + "\0" + op).
    // A changed fingerprint produces a different client_id and cannot deduplicate.
    if (staged.fingerprint !== currentFingerprint) {
      return { canSend: false, reason: "fingerprint_changed" };
    }
    if (!state.uncertainUnlocked) {
      return { canSend: false, reason: "uncertain_locked" };
    }
  }
  return { canSend: true };
}

const emptyAttachment: AttachmentState<never> = {
  status: "idle",
  error: "",
  uncertainUnlocked: false,
  modalOpen: false,
};

export function createAttachmentStore<F = File>() {
  const entries = new Map<string, ReturnType<typeof create>>();

  function create(id: string) {
    let state: AttachmentState<F> = emptyAttachment;
    const listeners = new Set<() => void>();

    function prune() {
      if (listeners.size || state.status !== "idle" || entries.get(id) !== store) return;
      entries.delete(id);
    }

    function update(next: AttachmentState<F>) {
      state = next;
      listeners.forEach((listener) => listener());
      prune();
    }

    const store = {
      snapshot: () => state,
      subscribe(listener: () => void) {
        entries.set(id, store);
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          // Leaving the conversation collapses the modal without dropping the
          // in-flight lock, staged file, or idempotency key.
          if (!listeners.size && state.modalOpen) {
            state = { ...state, modalOpen: false };
          }
          prune();
        };
      },
      stage(item: StagedAttachment<F>) {
        // Never overwrite an in-flight or unverified delivery.
        if (state.status === "sending" || state.status === "uncertain") return false;
        update({
          staged: item,
          status: "staged",
          error: "",
          errorStatus: undefined,
          uncertainUnlocked: false,
          modalOpen: true,
        });
        return true;
      },
      openModal() {
        if (!state.staged) return;
        update({ ...state, modalOpen: true });
      },
      closeModal() {
        if (state.status === "sending") return false;
        if (state.status === "staged") {
          update(emptyAttachment);
          return true;
        }
        update({ ...state, modalOpen: false });
        return true;
      },
      dismiss() {
        if (state.status === "sending") return false;
        update(emptyAttachment);
        return true;
      },
      unlockUncertain(currentFingerprint: string) {
        if (state.status !== "uncertain" || !state.staged) return false;
        if (state.staged.fingerprint !== currentFingerprint) return false;
        update({ ...state, uncertainUnlocked: true });
        return true;
      },
      lockUncertain() {
        if (state.status !== "uncertain") return;
        update({ ...state, uncertainUnlocked: false });
      },
      begin(currentFingerprint: string) {
        const guard = evaluateAttachmentSend(state, currentFingerprint);
        if (!guard.canSend || !state.staged) return undefined;
        const canRebind = state.status === "failed" && state.errorStatus === 403;
        const nextStaged: StagedAttachment<F> = canRebind
          ? { ...state.staged, fingerprint: currentFingerprint }
          : state.staged;
        update({
          ...state,
          staged: nextStaged,
          status: "sending",
          error: "",
          errorStatus: undefined,
        });
        return {
          key: nextStaged.key,
          file: nextStaged.file,
          kind: nextStaged.kind,
          fingerprint: nextStaged.fingerprint,
          finish(result?: { error?: string; status?: number }) {
            if (!result?.error) {
              update(emptyAttachment);
              return;
            }
            const kind = classifyAttachmentError(result.status);
            update({
              ...state,
              staged: nextStaged,
              status: kind.uncertain ? "uncertain" : "failed",
              error: result.error,
              errorStatus: result.status,
              uncertainUnlocked: false,
            });
          },
        };
      },
    };
    return store;
  }

  return (id: string) => entries.get(id) ?? create(id);
}

// ---------- Workflow reply review store ----------

export type ConversationWatermark = {
  token: string;
  summary: string;
};

export function buildConversationWatermark(conv: {
  last_message_at: string;
  last_preview: string;
  last_sender?: string;
}): ConversationWatermark {
  const sender = conv.last_sender?.trim();
  const preview = conv.last_preview.replace(/\s+/g, " ").trim();
  const summary = sender ? `${sender}：${preview || "(新消息)"}` : (preview || "(新消息)");
  return {
    token: JSON.stringify([conv.last_message_at, conv.last_sender ?? "", conv.last_preview]),
    summary: summary.slice(0, 120),
  };
}

export type ReviewReplyState = {
  text: string;
  baselineText: string;
  baselineRevision?: number;
  dirty: boolean;
  revisionChanged: boolean;
  baselineContext?: string;
  contextChanged: boolean;
  latestSummary: string;
  confirming: "none" | "send" | "discard";
  sending: boolean;
  uncertain: boolean;
  error: string;
};

const emptyReview: ReviewReplyState = {
  text: "",
  baselineText: "",
  dirty: false,
  revisionChanged: false,
  contextChanged: false,
  latestSummary: "",
  confirming: "none",
  sending: false,
  uncertain: false,
  error: "",
};

export function createReviewReplyStore() {
  const entries = new Map<string, ReturnType<typeof create>>();

  function create(id: string) {
    let state: ReviewReplyState = emptyReview;
    const listeners = new Set<() => void>();

    function prune() {
      if (listeners.size || state.sending || state.dirty || state.uncertain || entries.get(id) !== store) return;
      entries.delete(id);
    }

    function update(next: ReviewReplyState) {
      state = next;
      listeners.forEach((listener) => listener());
      prune();
    }

    const store = {
      snapshot: () => state,
      subscribe(listener: () => void) {
        entries.set(id, store);
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          // Leaving the review page clears open inline confirm, while preserving
          // edited draft, baseline watermark, in-flight lock, and uncertain state.
          if (!listeners.size && state.confirming !== "none") {
            state = { ...state, confirming: "none" };
          }
          prune();
        };
      },
      syncRun(reply: string, revision: number, runState: string) {
        if (runState !== "draft") {
          if (state !== emptyReview) update(emptyReview);
          return;
        }
        if (state.baselineRevision === undefined) {
          update({ ...state, text: reply, baselineText: reply, baselineRevision: revision });
          return;
        }
        if (revision === state.baselineRevision) {
          if (!state.dirty && state.text !== reply) {
            update({ ...state, text: reply, baselineText: reply });
          }
          return;
        }
        if (!state.dirty) {
          update({
            ...state,
            text: reply,
            baselineText: reply,
            baselineRevision: revision,
            revisionChanged: false,
            confirming: "none",
          });
          return;
        }
        if (!state.revisionChanged || state.confirming !== "none") {
          update({ ...state, revisionChanged: true, confirming: "none" });
        }
      },
      syncContext(watermark: ConversationWatermark) {
        if (!state.baselineContext) {
          update({ ...state, baselineContext: watermark.token });
          return;
        }
        if (watermark.token !== state.baselineContext) {
          if (!state.contextChanged || state.latestSummary !== watermark.summary || state.confirming !== "none") {
            update({
              ...state,
              contextChanged: true,
              latestSummary: watermark.summary,
              confirming: "none",
            });
          }
        }
      },
      acknowledgeChanges(currentRevision: number, watermark?: ConversationWatermark) {
        update({
          ...state,
          baselineRevision: currentRevision,
          revisionChanged: false,
          baselineContext: watermark?.token ?? state.baselineContext,
          contextChanged: false,
          latestSummary: "",
          error: "",
        });
      },
      edit(text: string) {
        if (state.sending) return;
        update({
          ...state,
          text,
          dirty: true,
          error: "",
          confirming: "none",
        });
      },
      requestConfirm(kind: "send" | "discard") {
        if (state.sending || state.uncertain) return false;
        if (kind === "send" && (!state.text.trim() || state.contextChanged || state.revisionChanged)) return false;
        update({ ...state, confirming: kind, error: "" });
        return true;
      },
      cancelConfirm() {
        if (state.confirming === "none") return;
        update({ ...state, confirming: "none" });
      },
      beginSend() {
        if (state.sending || state.uncertain || !state.text.trim() || state.contextChanged || state.revisionChanged) {
          return undefined;
        }
        const payload = state.text.trim();
        update({ ...state, sending: true, error: "", confirming: "none" });
        return {
          text: payload,
          finish(result?: { error?: string; status?: number }) {
            if (!result?.error) {
              update(emptyReview);
              return;
            }
            const kind = classifyWorkflowReplyError(result.status);
            update({
              ...state,
              sending: false,
              uncertain: kind.uncertain,
              revisionChanged: kind.conflict ? true : state.revisionChanged,
              error: result.error,
              confirming: "none",
            });
          },
        };
      },
      beginDiscard() {
        if (state.sending || state.uncertain) return undefined;
        update({ ...state, sending: true, error: "", confirming: "none" });
        return {
          finish(result?: { error?: string; status?: number }) {
            if (!result?.error) {
              update(emptyReview);
              return;
            }
            const kind = classifyWorkflowReplyError(result.status);
            update({
              ...state,
              sending: false,
              uncertain: kind.uncertain,
              error: result.error,
              confirming: "none",
            });
          },
        };
      },
      unlockUncertain() {
        if (!state.uncertain) return;
        update({ ...state, uncertain: false, error: "" });
      },
      clear() {
        if (state.sending) return;
        update(emptyReview);
      },
    };
    return store;
  }

  return (id: string) => entries.get(id) ?? create(id);
}
