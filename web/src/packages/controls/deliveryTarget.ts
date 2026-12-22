// Keep delivery targets pinned to their verified destination and guard per-card actions.

export type DeliveryProfile = {
  agent: string;
  project?: string;
  repo?: string;
  target?: string;
  test: string[];
};

export type DeliveryTarget = {
  agent: string;
  project: string;
  repo: string;
  target: string;
  warning?: string;
};

function describeProfile(profile: DeliveryProfile): string {
  return profile.repo
    ? `${profile.repo} → ${profile.target || "默认分支"}`
    : "本地验证";
}

export function chooseDeliveryProfile(
  profiles: readonly DeliveryProfile[] | null | undefined,
  agent: string,
): DeliveryTarget {
  const list = profiles ?? [];
  if (!list.length) return { agent: "", project: "", repo: "", target: "" };
  const picked = agent || (list.length === 1 ? list[0].agent : "");
  if (!picked) {
    return {
      agent: "",
      project: "",
      repo: "",
      target: "",
      warning: "请先选择交付仓库并确认目标分支。",
    };
  }
  const match = list.find(item => item.agent === picked);
  if (!match) {
    return {
      agent: "",
      project: "",
      repo: "",
      target: "",
      warning: `交付目标 ${picked} 已不可用，请重新选择仓库。`,
    };
  }
  return {
    agent: match.agent,
    project: match.project ?? "",
    repo: match.repo ?? "",
    target: match.target ?? "",
  };
}

export function checkDeliveryProfile(
  current: DeliveryTarget,
  profiles: readonly DeliveryProfile[] | null | undefined,
): DeliveryTarget {
  const list = profiles ?? [];
  if (!current.agent) {
    // Only auto-select a sole profile before any drift warning has occurred.
    if (!current.warning && list.length === 1) return chooseDeliveryProfile(list, list[0].agent);
    return current;
  }
  const match = list.find(item => item.agent === current.agent);
  if (!match) {
    return {
      agent: "",
      project: "",
      repo: "",
      target: "",
      warning: `交付目标 ${current.agent} 已移除或不可用，请重新选择仓库。`,
    };
  }
  const nextProject = match.project ?? "";
  const nextRepo = match.repo ?? "";
  const nextTarget = match.target ?? "";
  if (nextProject !== current.project || nextRepo !== current.repo || nextTarget !== current.target) {
    return {
      agent: "",
      project: "",
      repo: "",
      target: "",
      warning: `${current.agent} 的交付目标已变更为「${describeProfile(match)}」，请重新确认后再提交。`,
    };
  }
  return current;
}

export type CardActionTicket = {
  id: string;
  action: string;
  draftVersion: number;
};

export type CardActionSnapshot = {
  pending: Record<string, string>;
  errors: Record<string, string>;
};

export type CardActionGuard = {
  begin: (id: string, action: string, draftVersion?: number) => CardActionTicket | undefined;
  finish: (ticket: CardActionTicket, error?: string, currentDraftVersion?: number) => { clearDraft: boolean };
  isBusy: (id?: string) => boolean;
  pendingAction: (id: string) => string;
  errorOf: (id: string) => string;
  clearError: (id: string) => void;
  snapshot: () => CardActionSnapshot;
};

/** Per-card synchronous action lock with draft-version preservation for in-flight requests. */
export function createCardActionGuard(): CardActionGuard {
  const pending = new Map<string, CardActionTicket>();
  const errors = new Map<string, string>();

  return {
    begin(id, action, draftVersion = 0) {
      if (pending.has(id)) return undefined;
      const ticket: CardActionTicket = { id, action, draftVersion };
      pending.set(id, ticket);
      errors.delete(id);
      return ticket;
    },
    finish(ticket, error = "", currentDraftVersion) {
      if (pending.get(ticket.id) === ticket) pending.delete(ticket.id);
      if (error) {
        errors.set(ticket.id, error);
        return { clearDraft: false };
      }
      errors.delete(ticket.id);
      return {
        clearDraft: currentDraftVersion === undefined || currentDraftVersion === ticket.draftVersion,
      };
    },
    isBusy(id) {
      return id === undefined ? pending.size > 0 : pending.has(id);
    },
    pendingAction(id) {
      return pending.get(id)?.action ?? "";
    },
    errorOf(id) {
      return errors.get(id) ?? "";
    },
    clearError(id) {
      errors.delete(id);
    },
    snapshot() {
      const nextPending: Record<string, string> = {};
      for (const [key, ticket] of pending) nextPending[key] = ticket.action;
      const nextErrors: Record<string, string> = {};
      for (const [key, message] of errors) nextErrors[key] = message;
      return { pending: nextPending, errors: nextErrors };
    },
  };
}
