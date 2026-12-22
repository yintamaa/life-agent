import { useCallback, useEffect, useRef, useState } from "react";
import {
  baseValuesOf,
  configChanges,
  defaultConfigDraftStore,
  reconcileConfigSnapshot,
  resolveConfigConflict,
  type ConfigChange,
  type ConfigConflict,
  type ConfigDraftStore,
  type ConfigSnapshot,
} from "./configDraft";
import "./config.css";

export type Snapshot = ConfigSnapshot;
export type Change = ConfigChange;
type Group = { id: string; title: string; hint: string; expanded?: boolean };

export function changes(snapshot: Snapshot, draft: Record<string, string>): Change {
  return configChanges(snapshot, draft);
}

export function ConfigForm({ groups, load, save, draftStore = defaultConfigDraftStore }: {
  groups: Group[];
  load: () => Promise<Snapshot>;
  save: (change: Change) => Promise<Snapshot>;
  draftStore?: ConfigDraftStore;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [conflicts, setConflicts] = useState<Record<string, ConfigConflict>>({});
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(groups.map(g => [g.id, !!g.expanded])));
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [saved, setSaved] = useState(false);

  const busyRef = useRef(false);
  const loadSeq = useRef(0);
  const snapshotRef = useRef<Snapshot>();
  const draftRef = useRef<Record<string, string>>({});
  const firstSummaryRef = useRef<HTMLElement>(null);
  const conflictActionRef = useRef<HTMLButtonElement>(null);
  const retryInitialRef = useRef<HTMLButtonElement>(null);

  snapshotRef.current = snapshot;
  draftRef.current = draft;

  const expandForKeys = useCallback((nextSnapshot: Snapshot, keys: Iterable<string>) => {
    const keySet = new Set(keys);
    if (!keySet.size) return;
    setOpenGroups(prev => {
      const next = { ...prev };
      let changed = false;
      for (const field of nextSnapshot.fields) {
        if (keySet.has(field.key) && !next[field.group]) {
          next[field.group] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const fetchSnapshot = useCallback(async (mode: "initial" | "refresh") => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError("");
    try {
      const next = await load();
      if (seq !== loadSeq.current) return;
      const prevSnap = snapshotRef.current;
      const stored = mode === "initial" ? draftStore.read() : undefined;
      const activeDraft = prevSnap ? draftRef.current : (stored?.draft ?? {});
      const activeBase = prevSnap ? baseValuesOf(prevSnap) : (stored?.base ?? {});
      const reconciled = reconcileConfigSnapshot(next, activeBase, activeDraft);

      setSnapshot(next);
      setDraft(reconciled.draft);
      setConflicts(reconciled.conflicts);
      draftStore.write(next, reconciled.draft);
      setSaveError("");

      const conflictKeys = Object.keys(reconciled.conflicts);
      const remainingKeys = Object.keys(reconciled.draft);
      expandForKeys(next, [...conflictKeys, ...remainingKeys]);

      if (conflictKeys.length > 0) {
        setSaved(false);
        setNotice(`检测到 ${conflictKeys.length} 项配置已在服务端更新，请先逐项确认后再保存。`);
      } else if (reconciled.synced) {
        setSaved(true);
        setNotice("服务端已包含当前修改，无需重复提交。");
      } else if (remainingKeys.length > 0) {
        setSaved(false);
        setNotice(mode === "initial"
          ? `已恢复未保存的 ${remainingKeys.length} 项改动。`
          : `已刷新服务端版本，保留 ${remainingKeys.length} 项未冲突改动。`);
      } else if (mode === "refresh") {
        setSaved(false);
        setNotice("已刷新服务端最新配置。");
      }
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setLoadError((e as Error).message);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [draftStore, expandForKeys, load]);

  useEffect(() => {
    void fetchSnapshot("initial");
    return () => { loadSeq.current++; };
  }, [fetchSnapshot]);

  const change = snapshot && changes(snapshot, draft);
  const count = change ? Object.keys(change.values).length : 0;
  const conflictKeys = Object.keys(conflicts);
  const firstConflictKey = conflictKeys[0];
  const conflictCount = conflictKeys.length;

  useEffect(() => {
    if (!count) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [count]);

  function updateField(key: string, nextValue: string) {
    if (busyRef.current || !snapshot) return;
    const nextDraft = { ...draftRef.current, [key]: nextValue };
    setDraft(nextDraft);
    draftStore.write(snapshot, nextDraft);
    setSaved(false);
    setSaveError("");
    setNotice("");
  }

  function handleResolve(key: string, choice: "local" | "server") {
    if (busyRef.current || !snapshot) return;
    const resolved = resolveConfigConflict(draftRef.current, conflicts, key, choice);
    setDraft(resolved.draft);
    setConflicts(resolved.conflicts);
    draftStore.write(snapshot, resolved.draft);
    setSaveError("");
    const left = Object.keys(resolved.conflicts).length;
    setNotice(left ? `还有 ${left} 项冲突待确认。` : "冲突已确认，可继续保存配置。");
  }

  function discardAll() {
    if (busyRef.current) return;
    draftStore.clear();
    setDraft({});
    setConflicts({});
    setSaveError("");
    setLoadError("");
    setSaved(false);
    setNotice("已撤销未保存的改动。");
    requestAnimationFrame(() => firstSummaryRef.current?.focus());
  }

  if (!snapshot || !change) {
    return loadError ? (
      <div className="cfg-load-state" role="alert">
        <span>{loadError}</span>
        <button
          type="button"
          ref={retryInitialRef}
          aria-disabled={loading || undefined}
          onClick={() => { if (!loading) void fetchSnapshot("initial"); }}
        >
          {loading ? "正在重新读取…" : "重新读取"}
        </button>
      </div>
    ) : <p role="status">读取配置中…</p>;
  }

  return <form
    className="cfg-form"
    aria-busy={busy || loading || undefined}
    onInvalid={e => {
      const section = (e.target as HTMLElement).closest("details");
      const groupId = section?.getAttribute("data-group");
      if (section) section.open = true;
      if (groupId) setOpenGroups(prev => (prev[groupId] ? prev : { ...prev, [groupId]: true }));
    }}
    onSubmit={async e => {
      e.preventDefault();
      if (busyRef.current || loading) return;
      if (conflictCount > 0) {
        setSaveError(`还有 ${conflictCount} 项服务端冲突未确认，请先处理后再保存。`);
        conflictActionRef.current?.focus();
        conflictActionRef.current?.scrollIntoView?.({ block: "center" });
        return;
      }
      if (!count) return;
      busyRef.current = true;
      setBusy(true);
      setSaveError("");
      setNotice("");
      try {
        const next = await save(change);
        draftStore.clear();
        setSnapshot(next);
        setDraft({});
        setConflicts({});
        setSaved(true);
        setNotice("已保存服务端配置。");
      } catch (err) {
        setSaveError((err as Error).message);
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    }}
  >
    {groups.map((group, groupIndex) => {
      const fields = snapshot.fields.filter(f => f.group === group.id);
      if (!fields.length) return null;
      const groupConflicts = fields.filter(f => f.key in conflicts).length;
      const groupDirty = fields.some(f => f.key in change.values);
      return <details
        key={group.id}
        data-group={group.id}
        open={!!openGroups[group.id]}
        onToggle={e => {
          const isOpen = (e.currentTarget as HTMLDetailsElement).open;
          setOpenGroups(prev => (prev[group.id] === isOpen ? prev : { ...prev, [group.id]: isOpen }));
        }}
      >
        <summary ref={groupIndex === 0 ? firstSummaryRef : undefined}>
          {group.title}
          {fields.some(f => f.pending) && <small>待重启</small>}
          {groupDirty && <small>未保存</small>}
          {groupConflicts > 0 && <small className="cfg-badge-conflict">冲突 {groupConflicts}</small>}
        </summary>
        <p>{group.hint}</p>
        {fields.map(f => {
          const value = draft[f.key] ?? f.value;
          const conflict = conflicts[f.key];
          const commonProps = {
            "aria-label": f.label,
            "aria-disabled": busy || undefined,
          };
          return <div key={f.key} className={conflict ? "cfg-field is-conflict" : "cfg-field"}>
            <label>
              <span>{f.label}{f.pending && <em>待重启</em>}{f.hint && <small>{f.hint}</small>}</span>
              {f.kind === "bool"
                ? <input
                    {...commonProps}
                    type="checkbox"
                    checked={value === "true"}
                    onChange={e => updateField(f.key, String(e.target.checked))}
                  />
                : f.kind === "list" || f.kind === "patterns"
                ? <textarea
                    {...commonProps}
                    readOnly={busy}
                    rows={2}
                    placeholder="未设置"
                    value={value}
                    onChange={e => updateField(f.key, e.target.value)}
                  />
                : <input
                    {...commonProps}
                    readOnly={busy}
                    type={f.kind === "duration" ? "text" : "number"}
                    required
                    min={f.kind === "limit" ? 0 : 1}
                    max={1000000}
                    value={value}
                    onChange={e => updateField(f.key, e.target.value)}
                  />}
            </label>
            {conflict && <div className="cfg-conflict" role="alert">
              <p>服务端已改为「{conflict.server || "空"}」（原值「{conflict.base || "空"}」），本地草稿为「{conflict.local || "空"}」。</p>
              <div className="cfg-conflict-actions">
                <button
                  type="button"
                  ref={f.key === firstConflictKey ? conflictActionRef : undefined}
                  aria-disabled={busy || undefined}
                  onClick={() => handleResolve(f.key, "local")}
                >
                  保留我的值
                </button>
                <button
                  type="button"
                  aria-disabled={busy || undefined}
                  onClick={() => handleResolve(f.key, "server")}
                >
                  采用服务端值
                </button>
              </div>
            </div>}
          </div>;
        })}
      </details>;
    })}
    <footer>
      {(saveError || loadError) && <div role="alert" className="cfg-alert">
        <span>{saveError || loadError}</span>
        <button
          type="button"
          aria-disabled={loading || busy || undefined}
          onClick={() => { if (!loading && !busy) void fetchSnapshot("refresh"); }}
        >
          {loading ? "正在比对…" : "刷新并比对"}
        </button>
      </div>}
      <span role="status">
        {busy
          ? "正在保存…"
          : loading
          ? "正在刷新服务端配置…"
          : conflictCount > 0
          ? `${conflictCount} 项冲突待确认`
          : notice
          ? notice
          : count
          ? `${count} 项未保存`
          : saved
          ? "已保存"
          : "服务端配置"}
      </span>
      <button
        type="button"
        aria-disabled={loading || busy || undefined}
        onClick={() => { if (!loading && !busy) void fetchSnapshot("refresh"); }}
      >
        {loading ? "刷新中…" : "刷新"}
      </button>
      {count > 0 && <button
        type="button"
        aria-disabled={busy || undefined}
        onClick={discardAll}
      >
        撤销
      </button>}
      <button
        type="submit"
        aria-disabled={busy || loading || !count || conflictCount > 0 || undefined}
      >
        {busy ? "正在保存…" : conflictCount > 0 ? "请先确认冲突" : "保存配置"}
      </button>
    </footer>
  </form>;
}
