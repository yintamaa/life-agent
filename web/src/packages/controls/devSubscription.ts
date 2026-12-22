// Pure repository subscription rules: repo input parsing, collision detection,
// one-time secret dismissal guard, and developer page hash synchronization.

export type DevMode = "notify" | "advise" | "agent";
export type DevSourceSummary = {
  repo: string;
  mode: DevMode;
  agent: string;
  paused: boolean;
};

export type DevTab = "事件" | "Meego 交付" | "归档" | "订阅";

const REPO_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/;

export type RepoInputCheck = {
  normalized: string;
  valid: boolean;
  suggestion?: string;
  error?: string;
};

/** Validate owner/repo without mutating user input; extract a suggestion for pasted URLs or .git paths. */
export function parseRepoInput(raw: string): RepoInputCheck {
  const trimmed = raw.trim();
  if (!trimmed) return { normalized: "", valid: false };
  if (REPO_PATTERN.test(trimmed) && !trimmed.endsWith(".git")) {
    return { normalized: trimmed, valid: true };
  }

  let candidate = trimmed;
  // Handle ssh form like git@github.com:owner/repo.git
  const sshMatch = candidate.match(/^[^@\s]+@[^:\s]+:(.+)$/);
  if (sshMatch) {
    candidate = sshMatch[1];
  } else {
    // Handle https://host/owner/repo/... or host/owner/repo
    candidate = candidate.replace(/^https?:\/\/[^/\s]+\//i, "");
    if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\//.test(candidate)) {
      candidate = candidate.replace(/^[^/\s]+\//, "");
    }
  }
  candidate = candidate.replace(/^\/+/, "");
  const parts = candidate.split("/").filter(Boolean);
  if (parts.length >= 2) {
    const owner = parts[0];
    const name = parts[1].replace(/\.git$/i, "").replace(/[?#].*$/, "");
    const extracted = `${owner}/${name}`;
    if (REPO_PATTERN.test(extracted) && extracted !== trimmed) {
      return {
        normalized: trimmed,
        valid: false,
        suggestion: extracted,
        error: `仓库格式应为 owner/repo，可一键改为 ${extracted}`,
      };
    }
  }
  return {
    normalized: trimmed,
    valid: false,
    error: "仓库格式应为 owner/repo（仅含字母、数字、点、下划线或短横线）",
  };
}

/** Detect collision when creating a subscription (edit mode locks repo read-only). */
export function findSubscriptionCollision<T extends DevSourceSummary>(
  repo: string,
  originRepo: string | null,
  sources: readonly T[],
): T | undefined {
  if (originRepo !== null) return undefined;
  const target = repo.trim().toLowerCase();
  if (!target) return undefined;
  return sources.find(item => item.repo.toLowerCase() === target);
}

export type SecretGuardState = {
  repo: string;
  value: string;
  confirmed: boolean;
  confirmClose: boolean;
};

export function createSecretGuard(repo: string, value: string): SecretGuardState {
  return { repo, value, confirmed: false, confirmClose: false };
}

export function setSecretConfirmed(state: SecretGuardState, confirmed: boolean): SecretGuardState {
  return { ...state, confirmed, confirmClose: confirmed ? false : state.confirmClose };
}

/** Require explicit confirmation before closing an unconfirmed one-time secret. */
export function requestSecretClose(
  state: SecretGuardState,
): { allow: true } | { allow: false; next: SecretGuardState } {
  if (state.confirmed) return { allow: true };
  return { allow: false, next: { ...state, confirmClose: true } };
}

const TAB_TO_PARAM: Record<DevTab, string> = {
  "事件": "events",
  "Meego 交付": "deliveries",
  "归档": "archived",
  "订阅": "subscriptions",
};

const PARAM_TO_TAB: Record<string, DevTab> = {
  events: "事件",
  deliveries: "Meego 交付",
  archived: "归档",
  subscriptions: "订阅",
};

export function parseDevHash(hash: string): { tab: DevTab; delivery: string | null } {
  const query = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
  const params = new URLSearchParams(query);
  const delivery = params.get("delivery");
  if (delivery) return { tab: "Meego 交付", delivery };
  const tabParam = params.get("tab") ?? "";
  return { tab: PARAM_TO_TAB[tabParam] ?? "事件", delivery: null };
}

export function formatDevHash(currentHash: string, tab: DevTab): string {
  const raw = currentHash.replace(/^#\/?/, "");
  const [route, query = ""] = raw.split("?");
  if (route !== "dev") return currentHash;
  const params = new URLSearchParams(query);
  const key = TAB_TO_PARAM[tab];
  if (key === "events") params.delete("tab");
  else params.set("tab", key);
  if (tab !== "Meego 交付") params.delete("delivery");
  const nextQuery = params.toString();
  return "#/dev" + (nextQuery ? "?" + nextQuery : "");
}
