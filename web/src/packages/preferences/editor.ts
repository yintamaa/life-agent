import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";

export type Field = {
  key: string; label: string; hint: string; group: string; value: string; pending?: boolean; live?: boolean;
  options?: string[];
  kind: "choice" | "bool" | "list" | "patterns" | "duration" | "number" | "limit";
};
export type Snapshot = { version: string; fields: Field[] };
export type Change = { version: string; values: Record<string, string> };
export type Backend = {
  load: () => Promise<Snapshot>;
  save: (change: Change) => Promise<Snapshot>;
};
type Feedback = { group: string; error?: string; message?: string };
type Draft = Record<string, string>;

// Only the currently visible group is submitted. A hidden draft must never
// change the effect of the user's next Save or Undo.
export function changes(snapshot: Snapshot, draft: Draft, group?: string): Change {
  const values: Draft = {};
  for (const field of snapshot.fields) {
    if (group && field.group !== group) continue;
    const next = draft[field.key];
    if (next !== undefined && next !== field.value) values[field.key] = next;
  }
  return { version: snapshot.version, values };
}

function reason(e: unknown) {
  return e instanceof Error && !(e instanceof TypeError) ? e.message : tr("暂时连不上工作台，请检查连接后重试。");
}

// Keep this hook in the shell so in-app navigation doesn't destroy drafts.
// No server fields are persisted to browser storage.
export function useConfigEditor({ load, save, active = true, authorized = true }: Backend & {
  active?: boolean; authorized?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Draft>({});
  const [feedback, setFeedback] = useState<Feedback>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState("");
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState<string[]>([]);
  const session = useRef(0);
  const dirty = Object.keys(draft).length > 0;

  useEffect(() => {
    if (!feedback?.message || snapshot?.fields.some(
      field => field.group === feedback.group && field.key in draft)) return;
    const timer = setTimeout(() => setFeedback(undefined), 4500);
    return () => clearTimeout(timer);
  }, [feedback, draft, snapshot]);

  useEffect(() => {
    if (authorized) return;
    session.current++;
    setSnapshot(undefined);
    setDraft({});
    setReview([]);
    setFeedback(undefined);
    setError("");
    setSaving("");
    setLoading(false);
  }, [authorized]);

  useEffect(() => {
    if (!active || !authorized) {
      if (!dirty && !saving) {
        setSnapshot(undefined);
        setFeedback(undefined);
        setError("");
      }
      return;
    }
    if (snapshot) return;
    let alive = true;
    setError("");
    load().then(data => { if (alive) setSnapshot(data); })
      .catch(e => { if (alive) setError(reason(e)); });
    return () => { alive = false; };
  }, [load, active, authorized, dirty, saving, snapshot, retry]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function edit(field: Field, value: string) {
    setDraft(old => {
      const next = { ...old };
      if (value === field.value) delete next[field.key];
      else next[field.key] = value;
      return next;
    });
    setFeedback(undefined);
  }

  function clearGroup(group: string) {
    if (!snapshot) return;
    const keep = snapshot.fields.filter(f => f.group !== group);
    setDraft(old => changes({ ...snapshot, fields: keep }, old).values);
    setReview(keys => keys.filter(key => keep.some(f => f.key === key)));
    setFeedback(undefined);
  }

  async function submit(group: string) {
    if (!snapshot || saving || loading || !authorized) return;
    const change = changes(snapshot, draft, group);
    if (!Object.keys(change.values).length) return;
    const current = session.current;
    setSaving(group);
    setFeedback(undefined);
    try {
      const next = await save(change);
      if (current !== session.current) return;
      setSnapshot(next);
      clearGroup(group);
      const submitted = next.fields.filter(f => f.key in change.values);
      const confirmed = submitted.length === Object.keys(change.values).length && submitted.every(f => f.live && !f.pending);
      setFeedback({ group, message: confirmed ? tr("已保存并生效") : tr("已保存") });
    } catch (e) {
      if (current === session.current) setFeedback({ group, error: reason(e) });
    } finally {
      if (current === session.current) setSaving("");
    }
  }

  // Re-read after a version conflict. Keep only intentional edits. Show the
  // values on disk alongside them, and require an explicit second Save.
  async function compare(group: string) {
    if (!snapshot || loading || saving || !authorized) return;
    const current = session.current;
    setLoading(true);
    try {
      const next = await load();
      if (current !== session.current) return;
      const keep = changes(next, draft).values;
      const changed = next.fields.filter(f => f.key in keep &&
        snapshot.fields.some(prev => prev.key === f.key && prev.value !== f.value));
      setReview(keys => [...new Set([...keys, ...changed.map(f => f.key)])]);
      setSnapshot(next);
      setDraft(keep);
      setFeedback({ group, message: Object.keys(changes(next, keep, group).values).length
        ? tr("已读取最新设置，保留了你的修改。请核对后再保存。") : tr("已与最新设置一致") });
    } catch (e) {
      if (current === session.current) setFeedback({ group, error: reason(e) });
    } finally { if (current === session.current) setLoading(false); }
  }
  return {
    snapshot, draft, feedback, saving, loading, review, error, edit, clearGroup, submit, compare,
    reload: () => setRetry(n => n + 1),
  };
}
export type Editor = ReturnType<typeof useConfigEditor>;
