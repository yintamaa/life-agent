import { tr, locale } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { parseOutsideKey } from "../lib/agents";
import { stripActions } from "../packages/topics";
import { DraftText } from "../packages/priority";
import type { TaskEvent } from "../types";
import { RichText } from "./TaskDetail";

async function readContext(id: string, seq: number) {
  const outside = parseOutsideKey(id);
  const [task, events] = outside
    ? [undefined, await api.outsideEvents(outside.node, outside.id, seq - 1)] as const
    : await Promise.all([api.task(id), api.taskEvents(id, Math.max(0, seq - 26), 51)]);
  const main = task?.team?.role === "main";
  const visible = events.filter(event => ["user", "result", "error"].includes(event.type) ||
    (!main && event.type === "text"));
  if (!visible.some(event => event.seq === seq)) throw Error(tr("这条记录已变化，请返回重新查找"));
  return { main, archived: task?.team?.retired, title: task?.title, events: visible.slice(0, 51) };
}

export function DialogueContext({ id, seq, title, onOpen }: {
  id: string; seq: number; title?: string; onOpen: (id: string) => void;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof readContext>>>();
  const [error, fail] = useState("");
  const [revision, retry] = useState(0);
  const matched = useRef<HTMLElement>(null);
  useEffect(() => {
    let active = true;
    fail("");
    readContext(id, seq).then(value => { if (active) setData(value); })
      .catch(error => { if (active) fail(error.message || tr("读取失败")); });
    return () => { active = false; };
  }, [id, seq, revision]);
  useEffect(() => {
    if (data) matched.current?.scrollIntoView({ block: "start" });
  }, [data]);
  function render(event: TaskEvent) {
    const raw = event.payload.text || "";
    const text = data?.main && event.type === "result" ? stripActions(raw) : raw;
    if (!text) return null;
    const selected = event.seq === seq;
    return <article key={event.seq} ref={selected ? matched : undefined} className={selected ? "dialogue-match" : undefined}>
      <small>{selected && tr("匹配消息 ·") + " "}{event.type === "user" ? tr("我") : event.type === "error" ? tr("报错") : data?.main ? tr("小刺") : "Agent"}
        {" · "}{new Date(event.at).toLocaleString(locale())}</small>
      {event.type === "user" && event.payload.mode === "priority" ? <DraftText text={text}/> :
        <RichText text={text} session={["text", "result"].includes(event.type) ? id : undefined} seq={event.seq}/>}
    </article>;
  }
  return <section className="task-detail" aria-label={tr("查看对话原文")}>
    <header className="thread-head task-head">
      <div className="thread-title">
        <span className="thread-name">{title || data?.title || tr("对话原文")}</span>
        <span className="thread-meta">{data?.main ? data.archived ? tr("已归档 · 只读") : tr("小刺对话") : tr("正文搜索 · 只读片段")}</span>
      </div>
      {data && !data.main && <button className="btn btn-quiet" onClick={() => onOpen(id)}>{tr("打开完整会话")}</button>}
      {data?.main && !data.archived && <a className="btn btn-quiet" href={"#/xiaoci?topic=current&from=" + encodeURIComponent(id)}>{tr("继续对话")}</a>}
    </header>
    <div className="thread-body task-body dialogue-context">
      {error ? <div role="alert">{error} <button className="btn" onClick={() => retry(value => value + 1)}>{tr("重试")}</button></div>
        : data ? data.events.map(render) : <p role="status">{tr("正在定位原文…")}</p>}
    </div>
  </section>;
}
