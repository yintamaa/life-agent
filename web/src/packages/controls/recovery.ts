// Pure failure-recovery helpers with no host dependencies.

export function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

/**
 * Treat network failures, timeouts, mobile bridge generic Errors, and 408/504
 * as delivery-uncertain so the UI never auto-replays or fakes confirmation.
 */
export function isUncertainFailure(error: unknown): boolean {
  const status = errorStatus(error);
  if (status === undefined) return true;
  return status === 0 || status === 408 || status === 504;
}

/**
 * For idempotent create endpoints (e.g. POST /api/tasks), 409/502/504 and
 * transport errors may already have persisted the record on the hub.
 */
export function shouldKeepCreateKey(error: unknown): boolean {
  const status = errorStatus(error);
  if (status === undefined) return true;
  return status === 0 || status === 408 || status === 409 || status === 502 || status === 504;
}

export function describeFailure(error: unknown, fallback = "请检查服务连接"): string {
  const status = errorStatus(error);
  const raw = error instanceof Error ? error.message.trim() : typeof error === "string" ? error.trim() : "";
  if (status !== undefined) {
    if (!raw || raw === String(status)) {
      if (status === 403) return "无权限访问（HTTP 403）";
      if (status === 404) return "记录不存在或已移除（HTTP 404）";
      if (status === 503) return "服务暂不可用（HTTP 503）";
      if (status === 504) return "服务响应超时（HTTP 504）";
      if (status >= 500) return `服务异常（HTTP ${status}）`;
      return `请求失败（HTTP ${status}）`;
    }
    if (status >= 500 && !raw.includes(String(status))) return `${raw}（HTTP ${status}）`;
    return raw;
  }
  if (!raw || /^failed to fetch$/i.test(raw) || /^load failed$/i.test(raw) || /^networkerror/i.test(raw)) {
    return "网络连接中断";
  }
  return raw || fallback;
}

/**
 * Restore focus only when the user kept focus on the retry button that is
 * about to unmount. Never open a virtual keyboard on coarse-pointer devices.
 */
export function restoreRecoveryFocus(
  retryButton: HTMLButtonElement | null,
  safeTarget: HTMLElement | null,
  coarsePointer = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(pointer: coarse)").matches
    : false,
): boolean {
  if (!retryButton || !safeTarget || document.activeElement !== retryButton) return false;
  const tag = safeTarget.tagName;
  if (coarsePointer && (tag === "INPUT" || tag === "TEXTAREA" || safeTarget.isContentEditable)) {
    return false;
  }
  safeTarget.focus();
  return true;
}
