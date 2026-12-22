import { useEffect, useRef, useState } from "react";
import { ArrowLeft, History, X } from "lucide-react";
import "./topics.css";

export type Topic = { id: string; title: string; created: number };
export type Line = { author: string; text: string; kind?: "user" | "assistant" | "error"; at?: string };

function topicTitle(raw: string) {
  const line = raw.replace(/\r/g, "").split("\n").map(s => s.trim()).find(Boolean) ?? "";
  return line || "未命名话题";
}

function formatCreated(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return "创建于 " + new Date(ms).toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

export function TopicHistory({ current, viewingCurrent, resume, list, read }: {
  current?: string;
  viewingCurrent?: boolean;
  resume: () => void;
  list: () => Promise<Topic[]>;
  read: (id: string) => Promise<Line[]>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const backBtn = useRef<HTMLButtonElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLElement>(null);
  const version = useRef(0);
  const resuming = useRef(false);
  const lastOpenedId = useRef("");
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selected, select] = useState<Topic>();
  const [lines, setLines] = useState<Line[]>([]);
  const [error, fail] = useState("");
  const [loading, wait] = useState(false);

  async function show(topic?: Topic) {
    const ticket = ++version.current;
    if (topic) lastOpenedId.current = topic.id;
    select(topic);
    wait(true);
    fail("");
    try {
      if (topic) {
        const rows = await read(topic.id);
        if (ticket === version.current) setLines(rows);
      } else {
        const rows = await list();
        if (ticket === version.current) setTopics(rows);
      }
    } catch (e) {
      if (ticket === version.current) fail((e as Error).message || "读取失败");
    } finally {
      if (ticket === version.current) wait(false);
    }
  }

  useEffect(() => {
    if (!dialog.current?.open || loading) return;
    if (selected) {
      backBtn.current?.focus();
      return;
    }
    const targetId = lastOpenedId.current;
    if (targetId) {
      const btn = [...(body.current?.querySelectorAll<HTMLButtonElement>("button[data-topic-id]") ?? [])]
        .find(el => el.dataset.topicId === targetId);
      if (btn) { btn.focus(); return; }
    }
    if (document.activeElement === dialog.current || document.activeElement === closeBtn.current) {
      body.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }
  }, [selected, loading, topics.length]);

  const currentTopic = current ? topics.find(t => t.id === current) : undefined;
  const archived = topics.filter(t => t.id !== current);

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" onClick={() => {
      resuming.current = false;
      lastOpenedId.current = "";
      dialog.current?.showModal();
      void show();
    }}>
      <History size={16} aria-hidden />历史对话
    </button>
    <dialog className="topic-history" ref={dialog} aria-label="历史对话"
      onMouseDown={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}
      onClose={() => {
        version.current++;
        wait(false);
        select(undefined);
        fail("");
        setLines([]);
        if (resuming.current) {
          resuming.current = false;
          return;
        }
        requestAnimationFrame(() => trigger.current?.focus());
      }}>
      <header>
        {selected && <button ref={backBtn} type="button" aria-label="返回列表" onClick={() => void show()}><ArrowLeft size={18} aria-hidden /></button>}
        <strong>{selected ? topicTitle(selected.title) : "历史对话"}</strong>
        <button ref={closeBtn} type="button" aria-label="关闭历史" onClick={() => dialog.current?.close()}><X size={18} aria-hidden /></button>
      </header>
      <section ref={body} key={selected?.id ?? "list"}>
        {selected && <div className="topic-readonly" role="note">已归档对话，仅供回看。继续聊天请返回当前对话或开始新话题。</div>}
        {loading ? <p className="topic-status" role="status">读取中…</p>
          : error ? <div className="topic-error" role="alert"><span>{error}</span><button type="button" onClick={() => void show(selected)}>重试</button></div>
          : selected ? (
            lines.length ? lines.map((line, i) => (
              <article key={i} className={`topic-line is-${line.kind || "assistant"}`}>
                <div className="topic-line-head"><b>{line.author}</b>{line.at && <time>{line.at}</time>}</div>
                <p>{line.text}</p>
              </article>
            )) : <p className="topic-empty">暂无对话内容</p>
          ) : topics.length ? (
            <div className="topic-groups">
              {currentTopic && (
                <div className="topic-group">
                  <div className="topic-group-label">当前可继续</div>
                  <button type="button" className="topic-row is-current" data-topic-id={currentTopic.id} onClick={() => {
                    resuming.current = true;
                    dialog.current?.close();
                    resume();
                  }}>
                    <span className="topic-row-title">{topicTitle(currentTopic.title)}</span>
                    <small>
                      <span>{formatCreated(currentTopic.created)}</span>
                      <span className="topic-badge is-current">{viewingCurrent ? "当前对话 · 正在查看" : "继续对话"}</span>
                    </small>
                  </button>
                </div>
              )}
              {archived.length > 0 && (
                <div className="topic-group">
                  <div className="topic-group-label">已归档 · 只读回看（{archived.length}）</div>
                  {archived.map(topic => (
                    <button key={topic.id} type="button" className="topic-row" data-topic-id={topic.id} onClick={() => void show(topic)}>
                      <span className="topic-row-title">{topicTitle(topic.title)}</span>
                      <small>
                        <span>{formatCreated(topic.created)}</span>
                        <span className="topic-badge">只读回看</span>
                      </small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : <p className="topic-empty">还没有历史对话</p>}
      </section>
    </dialog>
  </>;
}
