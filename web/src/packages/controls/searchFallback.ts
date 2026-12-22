export interface FallbackCandidate<T> {
  id: string;
  label: string;
  count: number;
  target: T;
  /** True when switching this scope also updates a shared filter outside the picker. */
  shared?: boolean;
}

export interface FallbackState<T> {
  contextKey: string;
  pinned: boolean;
  actions: FallbackCandidate<T>[];
}

export function emptyFallbackState<T>(contextKey = ""): FallbackState<T> {
  return { contextKey, pinned: false, actions: [] };
}

/**
 * Deduplicates positive-count candidates in caller priority order and caps visible actions.
 */
export function selectFallbacks<T>(
  candidates: readonly FallbackCandidate<T>[],
  maxActions = 3,
): FallbackCandidate<T>[] {
  const seen = new Set<string>();
  const picked: FallbackCandidate<T>[] = [];
  for (const item of candidates) {
    if (item.count <= 0 || seen.has(item.id)) continue;
    seen.add(item.id);
    picked.push(item);
    if (picked.length >= maxActions) break;
  }
  return picked;
}

/**
 * Reconciles zero-match recovery buttons across background refreshes.
 *
 * Once a search context displays fallback actions, those button slots remain pinned
 * in place even if a background refresh later adds results to the current scope,
 * preventing a tap or click aimed at a fallback button from landing on a newly
 * inserted result row. Explicit context changes unpin and recompute.
 */
export function reconcileFallbacks<T>(
  previous: FallbackState<T>,
  contextKey: string,
  hasMatches: boolean,
  candidates: readonly FallbackCandidate<T>[],
  maxActions = 3,
): FallbackState<T> {
  if (previous.contextKey !== contextKey) {
    if (hasMatches) return emptyFallbackState(contextKey);
    const actions = selectFallbacks(candidates, maxActions);
    return { contextKey, pinned: actions.length > 0, actions };
  }

  if (previous.pinned) {
    const latest = new Map(candidates.map(item => [item.id, item]));
    const actions = previous.actions.map(prev => {
      const next = latest.get(prev.id);
      return next
        ? { ...prev, count: next.count, label: next.label, target: next.target, shared: next.shared }
        : { ...prev, count: 0 };
    });
    return { contextKey, pinned: true, actions };
  }

  if (hasMatches) return previous;
  const actions = selectFallbacks(candidates, maxActions);
  return actions.length > 0 ? { contextKey, pinned: true, actions } : previous;
}

export function fallbackSummary<T>(actions: readonly FallbackCandidate<T>[]): string {
  const total = actions.reduce((sum, item) => sum + item.count, 0);
  if (!total) return "";
  return `当前范围无匹配，其他范围有 ${total} 条`;
}
