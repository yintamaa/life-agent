import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Bot, Check, Pencil, Plus } from "lucide-react";
import {
  buildOverwriteChange,
  createEditDraft,
  inspectEdit,
  isConflictError,
  isUncertainCreateError,
  pickPostToggleFocus,
  resolveUncertainCreate,
  type EditDraft,
  type EditInspection,
  type SaveResult,
  type TodoChange,
  type TodoEntry,
  type UncertainCreate,
} from "./session";
import "./todo.css";

export type Entry = TodoEntry;
export type Change = TodoChange;

type Props = {
  items: Entry[];
  save: (change: Change) => Promise<SaveResult>;
  reload?: () => Promise<Entry[]>;
  newID: () => string;
  delegate: (item: Entry) => void;
  openChat: (id: string) => void;
  openTask: (id: string) => void;
  today: string;
};

type BusyKind = "" | "create" | "verify" | "edit" | "toggle";
type FocusTarget =
  | { kind: "check"; id: string }
  | { kind: "edit-btn"; id: string }
  | { kind: "edit-input" }
  | { kind: "tab" }
  | { kind: "add" };

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function canFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if ("disabled" in el && (el as HTMLButtonElement | HTMLInputElement).disabled) return false;
  if (el.getAttribute("aria-disabled") === "true") return false;
  if (el.getClientRects().length === 0) return false;
  return true;
}

function AddForm({ busy, busyKind, locked, title, due, onTitle, onDue, onSubmit, inputRef }: {
  busy: boolean;
  busyKind: BusyKind;
  locked: boolean;
  title: string;
  due: string;
  onTitle: (v: string) => void;
  onDue: (v: string) => void;
  onSubmit: () => Promise<void>;
  inputRef: React.RefObject<HTMLInputElement>;
}) {
  const blocked = busy || locked;
  const label = busyKind === "verify" ? "核对中…" : busyKind === "create" ? "添加中…" : <><Plus size={16} />添加</>;
  return (
    <form className="pt-form" aria-busy={busyKind === "create" || busyKind === "verify"} onSubmit={(event) => {
      event.preventDefault();
      if (!blocked && title.trim()) void onSubmit();
    }}>
      <input
        ref={inputRef}
        type="text"
        readOnly={busy}
        disabled={locked && !busy}
        aria-label="新待办"
        placeholder="记一件要做的事…"
        maxLength={500}
        value={title}
        onChange={(e) => { if (!blocked) onTitle(e.target.value); }}
      />
      <label>截止 <input
        type="date"
        readOnly={busy}
        disabled={locked && !busy}
        value={due}
        onChange={(e) => { if (!blocked) onDue(e.target.value); }}
      /></label>
      <button
        className="pt-submit"
        disabled={!busy && (locked || !title.trim())}
        aria-disabled={busy || undefined}
      >
        {label}
      </button>
    </form>
  );
}

function InlineEditor({ draft, inspection, busy, onChange, onCancel, onSave, onOverwrite, onAdoptLatest, inputRef }: {
  draft: EditDraft;
  inspection: EditInspection;
  busy: boolean;
  onChange: (next: Partial<Pick<EditDraft, "title" | "due">>) => void;
  onCancel: () => void;
  onSave: () => Promise<void>;
  onOverwrite: (confirmedRevision: number) => Promise<void>;
  onAdoptLatest: (live: Entry) => void;
  inputRef: React.RefObject<HTMLInputElement>;
}) {
  const conflict = inspection.kind === "conflict" ? inspection : undefined;
  const missing = inspection.kind === "missing";
  return (
    <form
      className={`pt-form pt-edit${conflict || missing ? " is-conflict" : ""}`}
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || missing || !draft.title.trim()) return;
        if (conflict) return;
        void onSave();
      }}
    >
      {conflict && (
        <div role="alert" className="pt-conflict">
          <p>
            {conflict.doneChanged
              ? `此待办已在其他位置标为「${conflict.live.done ? "已完成" : "待处理"}」。覆盖保存仅更新标题与截止日期，仍保持「${conflict.live.done ? "已完成" : "待处理"}」状态。`
              : "此待办已在其他位置更新，请确认最新内容后再保存。"}
            {conflict.contentChanged && ` 最新内容：「${conflict.live.title}」${conflict.live.due ? `（截止 ${conflict.live.due}）` : ""}`}
          </p>
          <div className="pt-conflict-actions">
            <button
              type="button"
              className="pt-submit"
              disabled={!busy && !draft.title.trim()}
              aria-disabled={busy || undefined}
              onClick={() => { if (!busy && draft.title.trim()) void onOverwrite(conflict.live.revision); }}
            >
              {busy ? "保存中…" : "覆盖保存"}
            </button>
            <button type="button" disabled={busy} onClick={() => onAdoptLatest(conflict.live)}>采用最新</button>
            <button type="button" disabled={busy} onClick={onCancel}>取消</button>
          </div>
        </div>
      )}
      {missing && (
        <div role="alert" className="pt-conflict">
          <p>此待办已不存在（可能已被移除）。草稿已保留，可复制后取消编辑。</p>
          <div className="pt-conflict-actions">
            <button type="button" disabled={busy} onClick={onCancel}>取消编辑</button>
          </div>
        </div>
      )}
      <input
        ref={inputRef}
        type="text"
        autoFocus
        readOnly={busy}
        aria-label="编辑标题"
        placeholder="记一件要做的事…"
        maxLength={500}
        value={draft.title}
        onChange={(e) => { if (!busy) onChange({ title: e.target.value }); }}
      />
      <label>截止 <input
        type="date"
        readOnly={busy}
        value={draft.due}
        onChange={(e) => { if (!busy) onChange({ due: e.target.value }); }}
      /></label>
      {!conflict && !missing && (
        <>
          <button type="button" disabled={busy} onClick={onCancel}>取消</button>
          <button
            className="pt-submit"
            disabled={!busy && !draft.title.trim()}
            aria-disabled={busy || undefined}
          >
            {busy ? "保存中…" : "保存"}
          </button>
        </>
      )}
    </form>
  );
}

export function Checklist({ items, save, reload, newID, delegate, openChat, openTask, today }: Props) {
  const [done, setDone] = useState(false);
  const [addTitle, setAddTitle] = useState("");
  const [addDue, setAddDue] = useState("");
  const [draftID, setDraftID] = useState(newID);
  const [uncertainCreate, setUncertainCreate] = useState<UncertainCreate | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>();
  const [busyKind, setBusyKind] = useState<BusyKind>("");
  const [busyID, setBusyID] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const submitting = useRef(false);
  const pendingFocus = useRef<FocusTarget | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const busy = busyKind !== "";
  const inspection = editDraft ? inspectEdit(editDraft, items, done) : undefined;
  const visible = items.filter((item) => item.done === done);
  const pinnedEditor = !!(editDraft && inspection && (
    inspection.kind === "missing" ||
    (inspection.kind === "conflict" && inspection.live.done !== done)
  ));
  const otherTabDraft = !!(editDraft && inspection?.kind === "other-tab");

  useIsoLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target || busy) return;
    const root = rootRef.current;
    if (!root) return;
    // Never steal focus when a modal dialog is open or focus already moved elsewhere intentionally.
    if (document.querySelector("dialog[open]")) {
      pendingFocus.current = null;
      return;
    }
    const active = document.activeElement;
    const shouldMove = !active || active === document.body || root.contains(active);
    if (!shouldMove) {
      pendingFocus.current = null;
      return;
    }
    const focusTabOrAdd = () => {
      const tab = root.querySelector<HTMLElement>('nav button[aria-pressed="true"]');
      if (canFocus(tab)) { tab.focus(); return; }
      if (canFocus(addInputRef.current)) addInputRef.current.focus();
    };
    if (target.kind === "add") {
      if (canFocus(addInputRef.current)) addInputRef.current.focus();
      else focusTabOrAdd();
    } else if (target.kind === "edit-input") {
      if (canFocus(editInputRef.current)) editInputRef.current.focus();
      else focusTabOrAdd();
    } else if (target.kind === "edit-btn") {
      const btn = [...root.querySelectorAll<HTMLElement>("button[data-edit-id]")].find((el) => el.dataset.editId === target.id);
      if (canFocus(btn)) btn.focus();
      else focusTabOrAdd();
    } else if (target.kind === "check") {
      const box = [...root.querySelectorAll<HTMLElement>("button[data-check-id]")].find((el) => el.dataset.checkId === target.id);
      if (canFocus(box)) box.focus();
      else focusTabOrAdd();
    } else {
      focusTabOrAdd();
    }
    pendingFocus.current = null;
  }, [items, done, editDraft, busy]);

  // If a late reload already confirmed the uncertain draft on the server while untouched, surface status.
  useEffect(() => {
    if (!uncertainCreate || busy) return;
    const landed = items.find((i) => i.id === uncertainCreate.id);
    if (landed && landed.title === addTitle.trim() && landed.due === addDue) {
      setUncertainCreate(null);
      setDraftID(newID());
      setAddTitle("");
      setAddDue("");
      setError("");
      setNotice("已确认加入待办");
    }
  }, [items, uncertainCreate, busy, addTitle, addDue, newID]);

  async function submitCreate() {
    const trimmed = addTitle.trim();
    if (!trimmed || submitting.current || editDraft) return;
    submitting.current = true;
    setError("");
    setNotice("");
    let activeCreateID = draftID;
    try {
      let targetChange: Change = { id: draftID, revision: 0, title: trimmed, due: addDue, done: false };

      if (uncertainCreate) {
        if (reload) {
          setBusyKind("verify");
          let latest: Entry[];
          try {
            latest = await reload();
          } catch {
            setError("无法核对上次提交是否已保存，请检查网络后重试");
            return;
          }
          const plan = resolveUncertainCreate(uncertainCreate, trimmed, addDue, latest, newID);
          if (plan.action === "already-saved") {
            setUncertainCreate(null);
            setDraftID(newID());
            setAddTitle("");
            setAddDue("");
            setNotice(plan.notice);
            pendingFocus.current = { kind: "add" };
            return;
          }
          if (plan.action === "update-existing") {
            activeCreateID = plan.change.id;
            setBusyKind("create");
            const result = await save(plan.change);
            setUncertainCreate(null);
            setDraftID(newID());
            setAddTitle("");
            setAddDue("");
            setNotice(result?.notice || plan.notice);
            pendingFocus.current = { kind: "add" };
            return;
          }
          activeCreateID = plan.nextDraftID;
          setDraftID(plan.nextDraftID);
          targetChange = plan.change;
        } else {
          const changed = trimmed !== uncertainCreate.title || addDue !== uncertainCreate.due;
          if (changed) {
            activeCreateID = newID();
            setDraftID(activeCreateID);
            targetChange = { id: activeCreateID, revision: 0, title: trimmed, due: addDue, done: false };
          } else {
            activeCreateID = uncertainCreate.id;
          }
        }
      }

      setBusyKind("create");
      const result = await save(targetChange);
      setUncertainCreate(null);
      setDraftID(newID());
      setAddTitle("");
      setAddDue("");
      setDone(false);
      if (result?.notice) setNotice(result.notice);
      pendingFocus.current = { kind: "add" };
    } catch (e) {
      if (isUncertainCreateError(e) || isConflictError(e)) {
        setUncertainCreate({ id: activeCreateID, title: trimmed, due: addDue });
        setError(`${(e as Error).message || "提交未确认"}（草稿已保留，重试前会先核对是否已创建）`);
      } else {
        setUncertainCreate(null);
        setError((e as Error).message || "保存失败");
      }
    } finally {
      submitting.current = false;
      setBusyKind("");
    }
  }

  async function submitEdit(confirmedRevision?: number) {
    if (!editDraft || submitting.current) return;
    const trimmed = editDraft.title.trim();
    if (!trimmed) return;
    let change: Change;
    if (confirmedRevision !== undefined) {
      const check = buildOverwriteChange(editDraft, confirmedRevision, itemsRef.current);
      if (!check.ok) {
        setError(check.reason === "missing" ? "此待办已不存在，无法覆盖保存" : "此待办再次更新，请确认最新内容后再覆盖保存");
        return;
      }
      change = check.change;
    } else {
      const live = itemsRef.current.find((i) => i.id === editDraft.id);
      if (!live) {
        setError("此待办已不存在，无法保存");
        return;
      }
      change = {
        id: live.id,
        revision: editDraft.baseRevision,
        title: trimmed,
        due: editDraft.due,
        done: live.done,
        source: live.source,
        conversation: live.conversation,
      };
    }

    submitting.current = true;
    setBusyKind("edit");
    setBusyID(editDraft.id);
    setError("");
    setNotice("");
    const savedID = editDraft.id;
    try {
      const result = await save(change);
      setEditDraft(undefined);
      if (result?.notice) setNotice(result.notice);
      pendingFocus.current = { kind: "edit-btn", id: savedID };
    } catch (e) {
      if (isConflictError(e)) {
        setError("待办已在其他位置更新，请核对最新内容后选择「覆盖保存」或「采用最新」");
      } else {
        setError((e as Error).message || "保存失败");
      }
    } finally {
      submitting.current = false;
      setBusyKind("");
      setBusyID("");
    }
  }

  async function toggleDone(item: Entry) {
    if (submitting.current || editDraft) return;
    const focusAfter = pickPostToggleFocus(visible, item.id);
    submitting.current = true;
    setBusyKind("toggle");
    setBusyID(item.id);
    setError("");
    setNotice("");
    try {
      const result = await save({
        id: item.id,
        revision: item.revision,
        title: item.title,
        due: item.due,
        done: !item.done,
        source: item.source,
        conversation: item.conversation,
      });
      if (result?.notice) setNotice(result.notice);
      pendingFocus.current = focusAfter.kind === "item" ? { kind: "check", id: focusAfter.id } : { kind: "tab" };
    } catch (e) {
      setError((e as Error).message || "更新失败");
    } finally {
      submitting.current = false;
      setBusyKind("");
      setBusyID("");
    }
  }

  function cancelEdit() {
    if (busy || !editDraft) return;
    const id = editDraft.id;
    setEditDraft(undefined);
    setError("");
    pendingFocus.current = { kind: "edit-btn", id };
  }

  function adoptLatest(live: Entry) {
    if (busy) return;
    setEditDraft(createEditDraft(live));
    setError("");
    setNotice("已同步最新内容");
    if (live.done !== done) setDone(live.done);
    pendingFocus.current = { kind: "edit-input" };
  }

  const editorNode = editDraft && inspection ? (
    <InlineEditor
      key={editDraft.id}
      draft={editDraft}
      inspection={inspection}
      busy={busy}
      inputRef={editInputRef}
      onChange={(next) => setEditDraft((cur) => cur ? { ...cur, ...next } : cur)}
      onCancel={cancelEdit}
      onSave={() => submitEdit()}
      onOverwrite={(rev) => submitEdit(rev)}
      onAdoptLatest={adoptLatest}
    />
  ) : null;

  return (
    <section ref={rootRef} className="pt-list" aria-label="个人待办" aria-busy={busy}>
      <h1>待办</h1>
      <AddForm
        busy={busyKind === "create" || busyKind === "verify"}
        busyKind={busyKind}
        locked={busy || !!editDraft}
        title={addTitle}
        due={addDue}
        onTitle={(v) => { setAddTitle(v); setNotice(""); }}
        onDue={(v) => { setAddDue(v); setNotice(""); }}
        onSubmit={submitCreate}
        inputRef={addInputRef}
      />
      <nav>
        {[false, true].map((value) => (
          <button
            key={String(value)}
            aria-pressed={done === value}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setDone(value);
              setError("");
            }}
          >
            {value ? "已完成" : "待处理"} <span>{items.filter((i) => i.done === value).length}</span>
          </button>
        ))}
      </nav>
      {otherTabDraft && editDraft && (
        <div role="status" className="pt-draft-bar">
          <span>正在编辑「{editDraft.baseTitle}」的草稿已暂存</span>
          <button type="button" disabled={busy} onClick={() => { setDone(editDraft.baseDone); pendingFocus.current = { kind: "edit-input" }; }}>回到编辑</button>
          <button type="button" disabled={busy} onClick={cancelEdit}>放弃编辑</button>
        </div>
      )}
      {notice && <p role="status" className="pt-status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {pinnedEditor && editorNode}
      {!visible.length && !pinnedEditor && (
        <p>{done ? "完成的待办会保留在这里。" : "暂无待办。可以直接记录，也可以从消息中加入。"}</p>
      )}
      {visible.map((item) => editDraft?.id === item.id && !pinnedEditor
        ? editorNode
        : (
          <article key={item.id}>
            <button
              className="pt-check"
              data-check-id={item.id}
              role="checkbox"
              aria-checked={done}
              aria-label={item.title}
              aria-disabled={busyID === item.id || undefined}
              disabled={(busy && busyID !== item.id) || !!editDraft}
              onClick={() => { if (!busy && !editDraft) void toggleDone(item); }}
            >
              {done && <Check size={15} />}
            </button>
            <div>
              <strong>{item.title}</strong>
              {busyKind === "toggle" && busyID === item.id && <span role="status" className="pt-row-busy">更新中…</span>}
              <footer>
                {item.due && (
                  <time className={!done && item.due < today ? "pt-late" : ""}>
                    {!done && item.due < today && "已逾期 · "}{item.due === today ? "今天" : item.due} 截止
                  </time>
                )}
                {item.conversation && (
                  <button onClick={() => openChat(item.conversation!)}>
                    {item.source || "来源会话"} <ArrowUpRight size={13} />
                  </button>
                )}
                <button
                  data-edit-id={item.id}
                  disabled={busy || !!editDraft}
                  onClick={() => { setEditDraft(createEditDraft(item)); setError(""); setNotice(""); }}
                >
                  <Pencil size={13} />编辑
                </button>
                {!done && (
                  <button disabled={busy || !!editDraft} onClick={() => delegate(item)}>
                    <Bot size={15} />交给 Agent
                  </button>
                )}
              </footer>
              {item.tasks.map((task) => (
                <button className="pt-task" key={task.id} onClick={() => openTask(task.id)}>
                  {task.status} · {task.title} <ArrowUpRight size={14} />
                </button>
              ))}
              {!!item.tasks.length && !done && <small>任务进度单独更新，办妥后请手动勾选。</small>}
            </div>
          </article>
        ))}
    </section>
  );
}
