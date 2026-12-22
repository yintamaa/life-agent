import { tr, locale } from "@life-agent/language/locale";
import { ChevronLeft, Search } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import "./search.css";

type Cursor = { id: string; seq: number; at: number };
export type DialogueHit = Cursor & {
  title: string; type: string; role?: string; parent_id?: string;
  workspace: string; runtime: string; node: string;
  prefix: string; text: string; suffix: string;
};
export type DialoguePage = { hits: DialogueHit[]; next?: Cursor; skipped?: number };
export type DialoguePosition = { trail: Cursor[]; top: number; node: string; index: number };
export type DialogueRequest = { query: string; before?: Cursor; node: string };
type Results = {
  data?: DialoguePage; busy: boolean; error?: string; input: RefObject<HTMLInputElement>;
  feedback: ReactNode; refresh: () => void;
};

export function DialogueSearch({ term, change, back, useResults, open, title, nodes, position, touch }: {
  term: string; change: (value: string) => void; back: () => void;
  useResults: (request: DialogueRequest | null) => Results; open: (hit: DialogueHit, position: DialoguePosition) => void;
  title: (hit: DialogueHit, node: string) => string; nodes: string[];
  position?: DialoguePosition; touch: boolean;
}) {
  const [node, setNode] = useState(position?.node ?? "");
  const [submitted, submit] = useState(position ? term.trim() : "");
  const [trail, setTrail] = useState<Cursor[]>(position?.trail ?? []);
  const [index, select] = useState(position?.index ?? 0);
  const [composing, compose] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef(position?.top);
  const query = term.trim();
  const offline = !!node && !nodes.includes(node);
  const ready = !!query && !composing && !offline && (!node || submitted === query);
  const result = useResults(ready ? { query, before: trail[trail.length - 1], node } : null);
  const current = ready && !result.busy && !result.error ? result.data : undefined;
  const hits = current?.hits ?? [];
  useEffect(() => {
    if (!result.data || !list.current) return;
    list.current.scrollTop = restore.current ?? 0;
    restore.current = undefined;
    select(previous => Math.min(previous, Math.max(0, result.data!.hits.length - 1)));
  }, [result.data]);
  function page(next: Cursor[]) {
    restore.current = undefined;
    setTrail(next);
    select(0);
    if (!touch) result.input.current?.focus();
  }
  function choose(hit: DialogueHit, index: number) {
    open(hit, { trail, node, index, top: list.current?.scrollTop ?? 0 });
  }
  return <>
    <div className="modal-input dialogue-input">
      <button type="button" className="btn btn-quiet" onClick={back}><ChevronLeft size={15}/>{tr("会话列表")}</button>
      <input type="search" aria-label={tr("搜索对话正文")} ref={result.input} autoFocus={!touch}
        value={term} placeholder={tr("输入聊过的一句话")} maxLength={128}
        onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}
        onChange={event => { change(event.target.value); submit(""); page([]); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (event.repeat) return;
            if (node && !ready && !offline) submit(query);
            else if (hits[index]) choose(hits[index], index);
          }
          if (hits.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const next = Math.min(hits.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
            select(next);
            list.current?.children[next]?.scrollIntoView({ block: "nearest" });
          }
        }}/>
      {node && <button className="btn" disabled={!query || composing || offline || ready && result.busy} onClick={() => {
        if (ready) result.refresh();
        else submit(query);
      }}><Search size={14}/>{tr("搜索")}</button>}
    </div>
    <div className="dialogue-scope">
      <select className="session-view" aria-label={tr("正文搜索范围")} value={node}
        onChange={event => { setNode(event.target.value); submit(""); page([]); }}>
        <option value="">{tr("工作台对话")}</option>
        {offline && <option value={node}>{tr("原窗口 ·")} {node}{tr("（离线）")}</option>}
        {nodes.map(name => <option key={name} value={name}>{tr("原窗口 ·")} {name}</option>)}
      </select>
      <span>{node ? tr("点搜索后将关键词发往这台电脑，仅查已列出的原窗口") : tr("所有来源，含小刺、已关闭和已隐藏的会话")}</span>
    </div>
    <div ref={list} className="modal-results dialogue-results" aria-label={tr("正文搜索结果")}>
      {offline ? <p role="status" className="modal-hint">{tr("这台电脑暂时没有可查的原窗口，请检查连接或切换搜索范围")}</p>
        : !ready ? <p className="modal-hint">{node ? tr("输入关键词后点搜索") : tr("查找指令、回复和报错。原窗口需另选在线电脑。")}</p>
        : result.error || result.busy ? <div className="modal-hint">{result.feedback}</div>
        : hits.map((hit, offset) => <button type="button" key={hit.id + ":" + hit.seq}
          className={"hit" + (index === offset ? " is-cursor" : "")} onClick={() => choose(hit, offset)}>
          <span className="hit-main">
            <b>{title(hit, node) || hit.title || hit.id}</b>
            <span className="dialogue-snippet">{hit.prefix}<mark>{hit.text}</mark>{hit.suffix}</span>
            <small>{[hit.type === "user" ? tr("我") : hit.type === "error" ? tr("报错") : hit.role === "main" ? tr("小刺") : "Agent",
              hit.workspace, hit.node, hit.runtime, hit.at > 0 && new Date(hit.at).toLocaleString(locale())].filter(Boolean).join(" · ")}</small>
          </span>
        </button>)}
      {ready && !result.busy && !result.error && !hits.length &&
        <p role="status" className="modal-hint">{node ? tr("这台电脑已读取的原窗口没有匹配内容") : tr("工作台对话中没有匹配内容")}</p>}
      {!!current?.skipped && <p role="status">{tr("有 {0} 个原窗口未能读取，请检查电脑连接并重试", current.skipped)}</p>}
      {ready && (trail.length > 0 || current?.next) && <div className="dialogue-pages">
        <button className="btn" disabled={!trail.length} onClick={() => page(trail.slice(0, -1))}>{tr("上一页")}</button>
        {tr("第 {0} 页", trail.length + 1)}
        <button className="btn" disabled={!current?.next} onClick={() => {
          if (current?.next) page([...trail, current.next]);
        }}>{tr("下一页")}</button>
      </div>}
    </div>
  </>;
}
