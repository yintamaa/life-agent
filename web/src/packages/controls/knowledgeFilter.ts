export type KnowledgeFilterState = {
  q: string;
  source: string;
  topicKey: string;
  conflicts: boolean;
  offset: number;
};

export type FilterChip = {
  id: "source" | "topic" | "conflicts" | "page";
  label: string;
  actionLabel: string;
};

export type KnowledgeFilterStore = {
  snapshot: () => KnowledgeFilterState;
  subscribe: (listener: () => void) => () => void;
  setQuery: (q: string) => void;
  setSource: (source: string) => void;
  clearSource: () => void;
  setTopic: (topicKey: string) => void;
  clearTopic: () => void;
  toggleConflicts: () => void;
  setConflicts: (conflicts: boolean) => void;
  setOffset: (offset: number) => void;
  firstPage: () => void;
  clearLibraryFilters: () => void;
  clearAll: () => void;
  reconcile: (validSources: Iterable<string>, validTopics: Iterable<string>, total: number) => boolean;
};

const emptyState: KnowledgeFilterState = {
  q: "",
  source: "",
  topicKey: "",
  conflicts: false,
  offset: 0,
};

// Framework-free tab-memory filter store shared across memory and library tabs.
// Individual filter mutations never wipe unrelated search terms or filters.
export function createKnowledgeFilterStore(initial?: Partial<KnowledgeFilterState>): KnowledgeFilterStore {
  let state: KnowledgeFilterState = { ...emptyState, ...initial };
  const listeners = new Set<() => void>();

  function update(next: KnowledgeFilterState) {
    if (
      next.q === state.q &&
      next.source === state.source &&
      next.topicKey === state.topicKey &&
      next.conflicts === state.conflicts &&
      next.offset === state.offset
    ) {
      return false;
    }
    state = next;
    for (const listener of listeners) listener();
    return true;
  }

  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setQuery(q) {
      update({ ...state, q, offset: 0 });
    },
    setSource(source) {
      update({ ...state, source, offset: 0 });
    },
    clearSource() {
      update({ ...state, source: "", offset: 0 });
    },
    setTopic(topicKey) {
      update({ ...state, topicKey, offset: 0 });
    },
    clearTopic() {
      update({ ...state, topicKey: "", offset: 0 });
    },
    toggleConflicts() {
      update({ ...state, conflicts: !state.conflicts, offset: 0 });
    },
    setConflicts(conflicts) {
      update({ ...state, conflicts, offset: 0 });
    },
    setOffset(offset) {
      update({ ...state, offset: Math.max(0, Math.floor(offset)) });
    },
    firstPage() {
      update({ ...state, offset: 0 });
    },
    clearLibraryFilters() {
      update({ ...state, source: "", topicKey: "", conflicts: false, offset: 0 });
    },
    clearAll() {
      update({ ...emptyState });
    },
    reconcile(validSources, validTopics, total) {
      const sourceSet = new Set(validSources);
      const topicSet = new Set(validTopics);
      let next = state;
      if (next.source && !sourceSet.has(next.source)) next = { ...next, source: "", offset: 0 };
      if (next.topicKey && !topicSet.has(next.topicKey)) next = { ...next, topicKey: "", offset: 0 };
      if (next.offset > 0 && total <= next.offset) next = { ...next, offset: 0 };
      return update(next);
    },
  };
}

export function activeLibraryChips(
  state: KnowledgeFilterState,
  options: { sourceLabel?: string; topicLabel?: string; pageSize?: number } = {},
): FilterChip[] {
  const chips: FilterChip[] = [];
  const pageSize = options.pageSize ?? 25;
  if (state.source) {
    const name = options.sourceLabel || state.source;
    chips.push({ id: "source", label: "来源 · " + name, actionLabel: "移除来源筛选 · " + name });
  }
  if (state.topicKey) {
    const name = options.topicLabel || state.topicKey;
    chips.push({ id: "topic", label: "主题 · " + name, actionLabel: "移除主题筛选 · " + name });
  }
  if (state.conflicts) {
    chips.push({ id: "conflicts", label: "同名待核对", actionLabel: "取消同名待核对筛选" });
  }
  if (state.offset > 0) {
    const pageNum = Math.floor(state.offset / pageSize) + 1;
    chips.push({ id: "page", label: "第 " + pageNum + " 页", actionLabel: "回到第 1 页" });
  }
  return chips;
}
