import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";

type StatusError = { status?: unknown; message?: unknown };

export function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as StatusError).status;
  return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && typeof (error as StatusError).message === "string") {
    return (error as StatusError).message as string;
  }
  return typeof error === "string" ? error : "";
}

/** Only treat HTTP 503 as "work disabled" when the hub explicitly says so. */
export function isWorkDisabledError(error: unknown): boolean {
  return errorStatus(error) === 503 && errorMessage(error).includes("未启用 Agent 协同");
}

/** Failures where the server may have accepted or partially processed the request. */
export function isUncertainFailure(error: unknown): boolean {
  const status = errorStatus(error);
  return status === undefined || status === 408 || status === 502 || status === 503 || status === 504;
}

/** Preserve an Idempotency-Key across uncertain failures and in-flight 409 conflicts. */
export function shouldKeepOpKey(error: unknown): boolean {
  const status = errorStatus(error);
  return isUncertainFailure(error) || status === 409;
}

export function describeFailure(error: unknown, fallback = "请检查服务连接后重试"): string {
  const status = errorStatus(error);
  const raw = errorMessage(error).trim();
  const numericOnly = !!raw && /^\d{3}$/.test(raw);
  const looksTransport = !status && (!raw || /failed to fetch|networkerror|load failed|fetch|abort/i.test(raw));
  if (looksTransport) return "无法连接本地服务，请检查网络或服务状态";
  if (status === 504 || status === 408) return raw && !numericOnly ? `${raw}（HTTP ${status}）` : `请求超时，结果未确认（HTTP ${status}）`;
  if (status === 503) return raw && !numericOnly ? `${raw}（HTTP 503）` : "服务暂时不可用（HTTP 503）";
  if (status === 502) return raw && !numericOnly ? `${raw}（HTTP 502）` : "网关或节点通信异常（HTTP 502）";
  if (status === 500) return raw && !numericOnly ? `${raw}（HTTP 500）` : "服务端处理失败（HTTP 500）";
  if (status === 409) return raw && !numericOnly ? raw : "请求与当前状态冲突（HTTP 409）";
  if (status === 410) return raw && !numericOnly ? `${raw}（HTTP 410）` : "状态已变化，结果待核对（HTTP 410）";
  if (status === 404) return raw && !numericOnly ? `${raw}（HTTP 404）` : "未找到对应记录（HTTP 404）";
  if (status === 403) return raw && !numericOnly ? `${raw}（HTTP 403）` : "当前无权执行此操作（HTTP 403）";
  if (status) return raw && !numericOnly ? `${raw}（HTTP ${status}）` : `请求失败（HTTP ${status}）`;
  return raw || fallback;
}

function isNaturallyFocusable(el: HTMLElement): boolean {
  const tag = el.tagName;
  if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return !(el as HTMLButtonElement).disabled;
  if (tag === "A" || tag === "AREA") return el.hasAttribute("href");
  return el.isContentEditable;
}

function isTextEntry(el: HTMLElement): boolean {
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

function hasOpenOverlay(ignore?: HTMLElement | null): boolean {
  if (typeof document === "undefined") return true;
  const overlays = document.querySelectorAll<HTMLElement>('dialog[open], .modal-scrim, [aria-modal="true"]');
  for (const overlay of overlays) {
    if (ignore && overlay.contains(ignore)) continue;
    if (overlay.getClientRects().length > 0) return true;
  }
  return false;
}

function isLayerBlocked(banner: HTMLElement): boolean {
  return hasOpenOverlay(banner);
}

function focusFirstVisible(
  candidates: Array<HTMLElement | null | undefined>,
  coarsePointer?: boolean,
): boolean {
  if (typeof document === "undefined") return false;
  const coarse = coarsePointer ?? (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  for (const candidate of candidates) {
    if (!candidate || !isVisibleElement(candidate)) continue;
    if (coarse && isTextEntry(candidate)) continue;
    if (!isNaturallyFocusable(candidate) && !candidate.hasAttribute("tabindex")) {
      candidate.tabIndex = -1;
    }
    candidate.focus({ preventScroll: true });
    if (document.activeElement === candidate) return true;
  }
  return false;
}

function isVisibleElement(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.closest("[hidden], [inert]")) return false;
  if (typeof getComputedStyle === "function") {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return el.getClientRects().length > 0;
}

/**
 * Restore focus safely when a recovery banner is about to clear.
 * Only acts if focus currently lives inside `banner` and no higher modal is open.
 * Never focuses text inputs on coarse pointers (touch).
 */
export function restoreRecoveryFocus(
  banner: HTMLElement | null,
  candidates: Array<HTMLElement | null | undefined>,
  coarsePointer?: boolean,
): boolean {
  if (typeof document === "undefined" || !banner) return false;
  const active = document.activeElement;
  if (!active || !banner.contains(active)) return false;
  if (isLayerBlocked(banner)) return false;
  return focusFirstVisible(candidates, coarsePointer);
}

/**
 * Tracks whether focus lived inside a recovery banner and synchronously restores focus
 * to the first visible safe candidate when the banner unmounts (without stealing focus
 * from modals, inputs, or intentionally moved focus).
 */
export function useRecoveryFocus(
  visible: boolean,
  getCandidates: () => Array<HTMLElement | null | undefined>,
  insideOverlay?: () => HTMLElement | null | undefined,
): RefObject<HTMLDivElement> {
  const bannerRef = useRef<HTMLDivElement>(null);
  const wasFocused = useRef(false);
  const prevVisible = useRef(visible);
  const candidatesRef = useRef(getCandidates);
  candidatesRef.current = getCandidates;
  const overlayRef = useRef(insideOverlay);
  overlayRef.current = insideOverlay;

  useEffect(() => {
    const el = bannerRef.current;
    if (!visible || !el) return;
    const sync = () => { wasFocused.current = el.contains(document.activeElement); };
    sync();
    document.addEventListener("focusin", sync, true);
    return () => { document.removeEventListener("focusin", sync, true); };
  }, [visible]);

  useLayoutEffect(() => {
    const cleared = prevVisible.current && !visible;
    prevVisible.current = visible;
    if (!cleared || !wasFocused.current) return;
    wasFocused.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    if (hasOpenOverlay(overlayRef.current?.())) return;
    focusFirstVisible(candidatesRef.current());
  }, [visible]);

  return bannerRef;
}

export interface BoundedDraftStore<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): void;
  subscribe(listener: () => void): () => void;
  version(): number;
}

/** In-memory bounded key-value store that protects active uncertain entries from eviction. */
export function createBoundedDraftStore<T>(
  maxEntries = 50,
  isProtected: (value: T) => boolean = () => false,
): BoundedDraftStore<T> {
  const entries = new Map<string, T>();
  const listeners = new Set<() => void>();
  let ver = 0;
  const emit = () => {
    ver++;
    listeners.forEach(fn => fn());
  };
  return {
    get: (key) => entries.get(key),
    set(key, value) {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, value);
      while (entries.size > maxEntries) {
        let evicted = false;
        for (const [k, v] of entries) {
          if (k !== key && !isProtected(v)) {
            entries.delete(k);
            evicted = true;
            break;
          }
        }
        if (!evicted) {
          if (entries.size > maxEntries * 4) {
            const oldest = entries.keys().next().value;
            if (oldest !== undefined && oldest !== key) entries.delete(oldest);
            else break;
          } else break;
        }
      }
      emit();
    },
    delete(key) {
      if (!entries.delete(key)) return;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => ver,
  };
}

export type SharedApprovalDecision = {
  status: "allowed" | "denied" | "expired" | "uncertain";
  decidedBy?: string;
  note?: string;
  at: number;
};

type ApprovalSnapshot = {
  inFlight: ReadonlySet<string>;
  decisions: ReadonlyMap<string, SharedApprovalDecision>;
};

/** Shared in-memory lock & terminal receipt cache so preview drawer and HomePage never desync. */
export function createApprovalSyncStore(maxEntries = 200) {
  const inFlight = new Set<string>();
  const decisions = new Map<string, SharedApprovalDecision>();
  const listeners = new Set<() => void>();
  let snap: ApprovalSnapshot = { inFlight: new Set(), decisions: new Map() };
  const emit = () => {
    snap = { inFlight: new Set(inFlight), decisions: new Map(decisions) };
    listeners.forEach(fn => fn());
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => snap,
    isBusy: (id: string) => inFlight.has(id),
    get: (id: string) => decisions.get(id),
    start(id: string): boolean {
      if (!id || inFlight.has(id)) return false;
      inFlight.add(id);
      emit();
      return true;
    },
    finish(id: string, decision?: SharedApprovalDecision) {
      inFlight.delete(id);
      if (decision) {
        if (decisions.has(id)) decisions.delete(id);
        decisions.set(id, decision);
        while (decisions.size > maxEntries) {
          const oldest = decisions.keys().next().value;
          if (oldest !== undefined) decisions.delete(oldest);
          else break;
        }
      }
      emit();
    },
    clearDecision(id: string) {
      if (decisions.delete(id)) emit();
    },
  };
}

export const approvalSync = createApprovalSyncStore();

export function useApprovalSync() {
  return useSyncExternalStore(approvalSync.subscribe, approvalSync.snapshot);
}

export type UncertainSubmitEntry = {
  text: string;
  message: string;
  at: number;
};

/** Shared in-memory uncertain-submit store keyed by destination (never evicts active entries). */
export function createUncertainSubmitStore() {
  const store = createBoundedDraftStore<UncertainSubmitEntry>(50, () => true);
  return {
    subscribe: store.subscribe,
    version: store.version,
    get: (key: string) => store.get(key),
    set: (key: string, entry: UncertainSubmitEntry) => store.set(key, entry),
    clear: (key: string) => store.delete(key),
  };
}

export const uncertainSubmits = createUncertainSubmitStore();

export function useUncertainSubmit(key: string) {
  useSyncExternalStore(uncertainSubmits.subscribe, uncertainSubmits.version);
  return uncertainSubmits.get(key);
}

export interface RecoveryAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export function RecoveryBanner({
  bannerRef,
  title,
  detail,
  details,
  retrying = false,
  onRetry,
  retryLabel = "重试",
  secondary,
  onDismiss,
  dismissLabel = "收起",
  compact = false,
  className = "",
  children,
}: {
  bannerRef?: RefObject<HTMLDivElement>;
  title: string;
  detail?: string;
  details?: string[];
  retrying?: boolean;
  onRetry?: () => void;
  retryLabel?: string;
  secondary?: RecoveryAction;
  onDismiss?: () => void;
  dismissLabel?: string;
  compact?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const extra = details?.filter(Boolean) ?? [];
  return (
    <div
      ref={bannerRef}
      role={retrying ? "status" : "alert"}
      aria-atomic="true"
      className={`recovery-banner${compact ? " is-compact" : ""}${retrying ? " is-retrying" : ""}${className ? " " + className : ""}`}
    >
      <div className="recovery-main">
        <span className="recovery-text">
          <strong>{retrying ? "正在重试…" : title}</strong>
          {!retrying && detail && <span className="recovery-detail"> · {detail}</span>}
        </span>
        {extra.length > 1 && (
          <details className="recovery-more">
            <summary>查看 {extra.length} 项异常</summary>
            <ul>{extra.map((line, i) => <li key={i}>{line}</li>)}</ul>
          </details>
        )}
        {children}
      </div>
      {(onRetry || secondary || onDismiss) && (
        <div className="recovery-actions">
          {onRetry && (
            <button
              type="button"
              className="recovery-btn recovery-btn-primary"
              aria-disabled={retrying}
              onClick={() => { if (!retrying) onRetry(); }}
            >
              {retrying ? "重试中…" : retryLabel}
            </button>
          )}
          {secondary && (
            <button
              type="button"
              className="recovery-btn"
              disabled={secondary.disabled || retrying}
              onClick={secondary.onClick}
            >
              {secondary.label}
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              className="recovery-btn recovery-btn-quiet"
              onClick={onDismiss}
            >
              {dismissLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
