import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, History, X } from "lucide-react";
import "./topics.css";

export type Topic = { id: string; title: string; created: number };
export type Line = { author: string; text: string; type?: string };

export function TopicHistory({ current, resume, list, read, renderLine }: {
  current?: string; resume: () => void;
  list: () => Promise<Topic[]>; read: (id: string) => Promise<Line[]>;
  renderLine?: (line: Line) => ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLElement>(null);
  const version = useRef(0);
  const resuming = useRef(false);
  const savedList = useRef<{ top: number; id: string }>({ top: 0, id: "" });
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loadedList, setLoadedList] = useState(false);
  const [selected, select] = useState<Topic>();
  const [lines, setLines] = useState<Line[]>([]);
  const [error, fail] = useState("");
  const [loading, wait] = useState(false);

  async function show(topic?: Topic) {
    const ticket = ++version.current;
    select(topic); wait(true); fail("");
    try {
      if (topic) {
        const rows = await read(topic.id);
        if (ticket === version.current) setLines(rows);
      } else {
        const rows = await list();
        if (ticket === version.current) {
          setTopics(rows);
          setLoadedList(true);
        }
      }
    } catch (e) {
      if (ticket === version.current) fail((e as Error).message);
    } finally {
      if (ticket === version.current) wait(false);
    }
  }

  function backToList() {
    version.current++;
    select(undefined);
    fail("");
    wait(false);
    if (!loadedList) {
      void show();
      return;
    }
    const { top, id } = savedList.current;
    requestAnimationFrame(() => {
      if (body.current) body.current.scrollTop = top;
      if (id && body.current) {
        const buttons = body.current.querySelectorAll<HTMLButtonElement>("button[data-topic-id]");
        for (const btn of buttons) {
          if (btn.dataset.topicId === id) { btn.focus({ preventScroll: true }); break; }
        }
      }
    });
  }

  const activeTopics = topics.filter(t => t.id === current);
  const archivedTopics = topics.filter(t => t.id !== current);

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" onClick={() => {
      resuming.current = false;
      savedList.current = { top: 0, id: "" };
      dialog.current?.showModal();
      void show();
    }}>
      <History size={16}/>历史对话
    </button>
    <dialog className="topic-history" ref={dialog} aria-label="历史对话"
      onMouseDown={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}
      onClose={() => {
        version.current++;
        const shouldResume = resuming.current;
        resuming.current = false;
        if (!shouldResume) trigger.current?.focus();
      }}>
      <header>
        {selected && <button type="button" aria-label="返回列表" onClick={backToList}><ArrowLeft size={18}/></button>}
        <strong>{selected?.title || "历史对话"}</strong>
        <button type="button" aria-label="关闭历史" onClick={() => dialog.current?.close()}><X size={18}/></button>
      </header>
      <section ref={body} key={selected?.id ?? "list"}>
        {loading ? <p role="status">读取中…</p> : error ? <p role="alert" className="topic-error">{error}<button type="button" onClick={() => show(selected)}>重试</button></p>
          : selected ? <>
            <div className="topic-readonly" role="note">已归档对话仅供回看；若要继续处理，请回到当前对话或开启新话题。</div>
            {lines.length ? lines.map((line, i) =>
              <article key={i}><b>{line.author}</b>{renderLine?.(line) ?? <p>{line.text}</p>}</article>) : <p>暂无对话内容</p>}
          </>
          : topics.length ? <>
            {activeTopics.length > 0 && <div className="topic-group">
              <h3>当前对话（可继续）</h3>
              {activeTopics.map(topic =>
                <button type="button" key={topic.id} data-topic-id={topic.id} onClick={() => {
                  resuming.current = true;
                  dialog.current?.close();
                  resume();
                }}>
                  <span>{topic.title || "未命名对话"}</span>
                  <small>创建于 {new Date(topic.created).toLocaleString("zh-CN")} · 继续对话</small>
                </button>)}
            </div>}
            {archivedTopics.length > 0 && <div className="topic-group">
              <h3>已归档（只读）</h3>
              {archivedTopics.map(topic =>
                <button type="button" key={topic.id} data-topic-id={topic.id} onClick={() => {
                  savedList.current = { top: body.current?.scrollTop ?? 0, id: topic.id };
                  void show(topic);
                }}>
                  <span>{topic.title || "未命名对话"}</span>
                  <small>创建于 {new Date(topic.created).toLocaleString("zh-CN")} · 只读回看</small>
                </button>)}
            </div>}
          </> : <p>还没有历史对话</p>}
      </section>
    </dialog>
  </>;
}
