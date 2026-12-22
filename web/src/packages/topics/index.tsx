import { tr, locale } from "@life-agent/language/locale";
import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, History, X } from "lucide-react";
import "./topics.css";

export type Topic = { id: string; title: string; created: number };
export type Line = { seq?: number; author: string; text: string; type?: string };

export function stripActions(text: string) {
  for (let start = text.lastIndexOf("```xiaoci"); start >= 0; start = start > 0 ? text.lastIndexOf("```xiaoci", start - 1) : -1) {
    if (start > 0 && text[start - 1] !== "\n") continue;
    const block = /^```xiaoci[ \t]*\r?\n[\s\S]*?```/.exec(text.slice(start));
    if (block) { text = text.slice(0, start) + text.slice(start + block[0].length); break; }
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function TopicHistory({ current, resume, list, read, renderLine }: {
  current?: string; resume: () => void;
  list: () => Promise<Topic[]>; read: (id: string) => Promise<Line[]>;
  renderLine?: (line: Line, id: string) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const version = useRef(0);
  const [topics, setTopics] = useState<Topic[]>([]);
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
        if (ticket === version.current) setTopics(rows);
      }
    } catch (e) {
      if (ticket === version.current) fail((e as Error).message);
    } finally {
      if (ticket === version.current) wait(false);
    }
  }
  return <>
    <button aria-haspopup="dialog" onClick={() => { dialog.current?.showModal(); void show(); }}>
      <History size={16}/>{tr("历史对话")}
    </button>
    <dialog className="topic-history" ref={dialog} aria-label={tr("历史对话")} onClose={() => { version.current++; }}>
      <header>
        {selected && <button aria-label={tr("返回列表")} onClick={() => show()}><ArrowLeft size={18}/></button>}
        <strong>{selected?.title || tr("历史对话")}</strong>
        <button aria-label={tr("关闭历史")} onClick={() => dialog.current?.close()}><X size={18}/></button>
      </header>
      <section key={selected?.id}>
        {loading ? <p role="status">{tr("读取中…")}</p> : error ? <p role="alert">{error}<button onClick={() => show(selected)}>{tr("重试")}</button></p>
          : selected ? lines.length ? lines.map((line, i) =>
            <article key={i}><b>{line.author}</b>{renderLine?.(line, selected.id) ?? <p>{line.text}</p>}</article>) : <p>{tr("暂无对话内容")}</p>
          : topics.length ? topics.map(topic =>
            <button key={topic.id} onClick={() => {
              if (topic.id !== current) return void show(topic);
              dialog.current?.close(); resume();
            }}>
              <span>{topic.title}</span>
              <small>{new Date(topic.created).toLocaleString(locale())} · {topic.id === current ? tr("继续对话") : tr("查看归档")}</small>
            </button>) : <p>{tr("还没有历史对话")}</p>}
      </section>
    </dialog>
  </>;
}
