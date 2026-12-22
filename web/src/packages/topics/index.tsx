import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, History, X } from "lucide-react";
import "./topics.css";

export type Topic = { id: string; title: string; created: number };
export type Line = { author: string; text: string };

export function partitionTopics(topics: readonly Topic[], current?: string): {
  currentTopic?: Topic;
  archived: Topic[];
} {
  let currentTopic: Topic | undefined;
  const archived: Topic[] = [];
  for (const topic of topics) {
    if (current && topic.id === current && !currentTopic) currentTopic = topic;
    else archived.push(topic);
  }
  return { currentTopic, archived };
}

function formatCreated(created: number): string {
  if (!Number.isFinite(created) || created <= 0) return "时间未知";
  return "创建于 " + new Date(created).toLocaleString("zh-CN");
}

export function TopicHistory({ current, resume, list, read }: {
  current?: string;
  resume: () => void;
  list: () => Promise<Topic[]>;
  read: (id: string) => Promise<Line[]>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const section = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const version = useRef(0);
  const resuming = useRef(false);
  const listScroll = useRef(0);
  const lastArchivedId = useRef<string | null>(null);
  const pendingRestore = useRef(false);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selected, select] = useState<Topic>();
  const [lines, setLines] = useState<Line[]>([]);
  const [error, fail] = useState("");
  const [loading, wait] = useState(false);

  async function show(topic?: Topic, preserveScroll = false) {
    const ticket = ++version.current;
    select(topic);
    wait(true);
    fail("");
    try {
      if (topic) {
        const rows = await read(topic.id);
        if (ticket !== version.current) return;
        setLines(rows);
      } else {
        const rows = await list();
        if (ticket !== version.current) return;
        setTopics(rows);
      }
    } catch (e) {
      if (ticket !== version.current) return;
      fail((e as Error).message || "读取失败");
    } finally {
      if (ticket === version.current) {
        wait(false);
        if (!preserveScroll && section.current) section.current.scrollTop = 0;
      }
    }
  }

  function openDialog() {
    const el = dialog.current;
    if (!el || el.open) return;
    resuming.current = false;
    listScroll.current = 0;
    lastArchivedId.current = null;
    pendingRestore.current = false;
    setLines([]);
    el.showModal();
    closeButton.current?.focus({ preventScroll: true });
    void show();
  }

  function openArchived(topic: Topic) {
    listScroll.current = section.current?.scrollTop ?? 0;
    lastArchivedId.current = topic.id;
    pendingRestore.current = false;
    void show(topic);
    requestAnimationFrame(() => {
      if (dialog.current?.open) backButton.current?.focus({ preventScroll: true });
    });
  }

  function backToList() {
    version.current++;
    wait(false);
    fail("");
    pendingRestore.current = true;
    select(undefined);
    if (!topics.length) void show(undefined, true);
  }

  function continueCurrent() {
    resuming.current = true;
    dialog.current?.close();
    requestAnimationFrame(() => resume());
  }

  // Restore list scroll and item focus when returning from archived detail view.
  useLayoutEffect(() => {
    if (!dialog.current?.open || selected || loading || !pendingRestore.current) return;
    pendingRestore.current = false;
    const scroller = section.current;
    if (scroller) scroller.scrollTop = listScroll.current;
    const id = lastArchivedId.current;
    if (id && scroller) {
      const target = Array.from(scroller.querySelectorAll<HTMLButtonElement>("button[data-topic-id]"))
        .find(el => el.dataset.topicId === id);
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
    }
    if (!dialog.current.contains(document.activeElement)) {
      closeButton.current?.focus({ preventScroll: true });
    }
  }, [selected, loading, topics]);

  // Keep focus inside the open dialog if a transient button (like retry) unmounts.
  useEffect(() => {
    const el = dialog.current;
    if (!el?.open || loading) return;
    if (el.contains(document.activeElement)) return;
    if (selected && backButton.current) backButton.current.focus({ preventScroll: true });
    else closeButton.current?.focus({ preventScroll: true });
  }, [loading, error, selected]);

  const { currentTopic, archived } = partitionTopics(topics, current);

  return <>
    <button
      ref={trigger}
      type="button"
      className="topic-history-trigger"
      aria-haspopup="dialog"
      onClick={openDialog}
    >
      <History size={16} aria-hidden />历史对话
    </button>
    <dialog
      className="topic-history"
      ref={dialog}
      aria-label={selected ? `已归档对话：${selected.title}` : "历史对话"}
      onMouseDown={e => { if (e.target === dialog.current) dialog.current?.close(); }}
      onClose={() => {
        version.current++;
        wait(false);
        fail("");
        select(undefined);
        pendingRestore.current = false;
        const shouldReturn = !resuming.current;
        resuming.current = false;
        if (shouldReturn) {
          requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
        }
      }}
    >
      <header>
        {selected && (
          <button ref={backButton} type="button" aria-label="返回列表" onClick={backToList}>
            <ArrowLeft size={18} aria-hidden />
          </button>
        )}
        <strong>{selected?.title || "历史对话"}</strong>
        <button ref={closeButton} type="button" aria-label="关闭历史" onClick={() => dialog.current?.close()}>
          <X size={18} aria-hidden />
        </button>
      </header>
      <section ref={section} key={selected ? "detail-" + selected.id : "list"}>
        {selected && (
          <p className="topic-readonly-note" role="note">
            已归档对话 · 仅供回看，如需继续请切回当前对话或发起新话题。
          </p>
        )}
        {loading ? (
          <p className="topic-status" role="status">读取中…</p>
        ) : error ? (
          <div className="topic-error" role="alert">
            <span>{error}</span>
            <button type="button" className="topic-retry" onClick={() => void show(selected, !selected && pendingRestore.current)}>重试</button>
          </div>
        ) : selected ? (
          lines.length ? lines.map((line, i) => (
            <article key={i}>
              <b>{line.author}</b>
              <p>{line.text}</p>
            </article>
          )) : <p className="topic-status">暂无可显示的对话内容</p>
        ) : topics.length ? (
          <div className="topic-groups">
            {currentTopic && (
              <div className="topic-group" role="group" aria-label="当前对话（可继续）">
                <div className="topic-group-head">当前对话 · 可继续</div>
                <button type="button" className="topic-item is-current" data-topic-id={currentTopic.id} onClick={continueCurrent}>
                  <span className="topic-item-title">{currentTopic.title || "当前对话"}</span>
                  <small>{formatCreated(currentTopic.created)} · 继续当前对话</small>
                </button>
              </div>
            )}
            {archived.length > 0 && (
              <div className="topic-group" role="group" aria-label="已归档（仅回看）">
                <div className="topic-group-head">已归档 · 仅回看（{archived.length}）</div>
                {archived.map(topic => (
                  <button key={topic.id} type="button" className="topic-item" data-topic-id={topic.id} onClick={() => openArchived(topic)}>
                    <span className="topic-item-title">{topic.title || "未命名对话"}</span>
                    <small>{formatCreated(topic.created)} · 只读回看</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="topic-status">还没有历史对话</p>
        )}
      </section>
    </dialog>
  </>;
}
