import { tr } from "@life-agent/language/locale";
import { calendarEvent, cardLink, feishuCard, isMessageCard, messageSummary, messageText } from "../packages/message-display";
import { Md } from "../lib/md";
import { Agenda, CalendarCard, richPreview } from "../packages/richtext";
import { Fragment, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CheckCheck, ChevronDown, FileText, Image as ImageIcon, Link2, PanelsTopLeft, SlidersHorizontal, Smile, X } from "lucide-react";
import { inlineEmotions } from "../lib/feishuEmoji";
import type { Message } from "../types";

const options = [
  ["images", "图片", ImageIcon],
  ["inline", "富文本配图", PanelsTopLeft],
  ["stickers", "表情包", Smile],
  ["reactions", "消息下方的表情回应", Smile],
  ["cards", "展开卡片正文", FileText],
  ["links", "可点击链接", Link2],
] as const;
type Key = typeof options[number][0];
type Preferences = Record<Key | "receipts", boolean>;
const defaults: Preferences = { images: true, inline: true, stickers: true, reactions: true, cards: true, links: true, receipts: false };
const storageKey = "life-agent.feishu.display.v1";
function read(): Preferences {
  const result = { ...defaults };
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) || "{}");
    for (const [key] of options) if (typeof raw?.[key] === "boolean") result[key] = raw[key];
    result.receipts = raw?.receipts === true;
  } catch { /* Private browsing may disable site storage. */ }
  return result;
}
let current = read();
const listeners = new Set<() => void>();
function update(value: Preferences) {
  current = value;
  listeners.forEach(fn => fn());
}
function onStorage(event: StorageEvent) {
  if (!event.key || event.key === storageKey) update(read());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}
export const useFeishuDisplay = () => useSyncExternalStore(subscribe, () => current);

export function FeishuSettings({ inline = false }: { inline?: boolean }) {
  const prefs = useFeishuDisplay();
  const dialog = useRef<HTMLDialogElement>(null);
  const [temporary, setTemporary] = useState(false);
  const change = (value: Preferences) => {
    update(value);
    try { localStorage.setItem(storageKey, JSON.stringify(value)); setTemporary(false); }
    catch { setTemporary(true); }
  };
  const fields = <div className="feishu-options">
    <p>{tr("勾选后在聊天中直接显示。取消勾选不会删除消息，图片仍可点开查看。")}</p>
    {options.map(([key, label, Icon]) => <label key={key}>
      <Icon size={16} /><span>{tr(label)}</span>
      <input type="checkbox" checked={prefs[key]} onChange={e => change({ ...prefs, [key]: e.target.checked })} />
    </label>)}
    <label>
      <CheckCheck size={16} /><span>{tr("向飞书同步已读")}</span>
      <input type="checkbox" checked={prefs.receipts} onChange={e => change({ ...prefs, receipts: e.target.checked })} />
    </label>
    <p>{tr("开启后，在本机从列表点开飞书会话，会将聊天标为已读至已加载的最新来信，对方可见。后台同步和 AI 分拣不会上报。关闭后无法撤回已发送的回执。")}</p>
    <div><small>{temporary ? tr("本次更改仅在当前页面生效") : tr("自动保存到此浏览器")}</small>
      <button className="btn btn-ghost btn-sm" onClick={() => change(defaults)}>{tr("恢复默认")}</button>
    </div>
  </div>;
  if (inline) return <details className="feishu-settings">
    <summary><SlidersHorizontal size={15} />{tr("飞书内容")}<ChevronDown size={14} /></summary>{fields}
  </details>;
  return <>
    <button className="btn btn-ghost" aria-label={tr("飞书内容")} title={tr("飞书内容")} onClick={() => dialog.current?.showModal()}>
      <SlidersHorizontal size={15} /><span className="btn-label">{tr("飞书内容")}</span>
    </button>
    <dialog ref={dialog} className="modal handoff template-editor feishu-dialog" aria-label={tr("飞书内容")}>
      <div className="handoff-head">{tr("飞书内容")}<button className="handoff-x" aria-label={tr("关闭")} onClick={() => dialog.current?.close()}><X size={16} /></button></div>
      {fields}
    </dialog>
  </>;
}

function linked(text: string, enable: boolean) {
  if (!enable) return text;
  return text.split(/(https?:\/\/[^\s<>"'，。！？、；：）】」]+)/gi).map((piece, index) => {
    if (index % 2 === 0) return piece;
    const href = piece.replace(/[.,;!?)}\]]+$/, "");
    try {
      const url = new URL(href);
      if (!url.hostname || url.username || url.password) return piece;
    } catch { return piece; }
    return <Fragment key={index}><a href={href} target="_blank" rel="noopener noreferrer">{href}</a>{piece.slice(href.length)}</Fragment>;
  });
}

// Media keys stay out of the bubble and the conversation list.
export function feishuPreview(text: string, type?: string) {
  return inlineEmotions(messageText(text, type));
}

export function messagePreview(text: string, feishu: boolean, type?: string) {
  const body = feishu ? text.replace(/^\[(?:富文本|卡片)\]\s*/, "") : text;
  const event = feishu && calendarEvent(body);
  if (event) return `[${event.label}] ${event.title}`;
  return richPreview(body) ?? (feishu ? inlineEmotions(messageSummary(text, type)) : text);
}

function cardLine(line: string, links: boolean) {
  const result: ReactNode[] = [];
  let at = 0;
  for (const m of line.matchAll(/\*\*([^*]{1,500})\*\*|\[([^\]\n]{1,512})\]\(([^)\s]{1,8192})\)/g)) {
    const pos = m.index!;
    if (pos > at) result.push(<Fragment key={"t" + pos}>{linked(line.slice(at, pos), links)}</Fragment>);
    const href = links && cardLink(m[3]);
    result.push(m[1] ? <strong key={pos}>{m[1]}</strong> : href
      ? <a key={pos} href={href} title={href} target="_blank" rel="noopener noreferrer">{m[2]}</a>
      : m[2]);
    at = pos + m[0].length;
  }
  result.push(linked(line.slice(at), links));
  return result;
}

function MessageCard({ text, prefs }: { text: string; prefs: Preferences }) {
  const card = useMemo(() => feishuCard(text), [text]);
  const rows = card.body.split(/\n+/).filter(line => line.trim());
  return <details className="im-card" data-tone={card.tone} open={prefs.cards}>
    <summary>{card.title}</summary>
    <div>
      <Md text={card.body} inline={prefs.inline} links={prefs.links} fallback={
        rows.map((line, i) => line === "——" ? <hr key={i} /> : <p key={i}>{cardLine(line, prefs.links)}</p>)
      }/>
      {card.incomplete && <small>{tr("历史卡片仅保留了部分内容")}</small>}
      {!rows.length && !card.incomplete && <small>{tr("原消息未提供可预览的正文")}</small>}
    </div>
  </details>;
}

export function FeishuBody({ message: m, prefs, images, renderImage }: {
  message: Message; prefs: Preferences; images: number; renderImage: (i: number, enabled: boolean) => ReactNode;
}) {
  const sticker = m.type === "sticker";
  if (sticker || m.type === "image") {
    if (!images) return <span className="im-unavailable">{sticker ? tr("表情包") : tr("图片")} {tr("· 暂无可用预览")}</span>;
    return <>{Array.from({ length: images }, (_, i) => renderImage(i, sticker ? prefs.stickers : prefs.images))}</>;
  }
  const event = calendarEvent(m.text);
  if (event) return <Agenda options={prefs} entries={[{
    label: event.invitation || event.label, title: event.title, when: event.time, place: event.location, attendees: event.attendees,
  }]}/>;
  if (isMessageCard(m.text, m.type)) {
    const card = <MessageCard text={m.text} prefs={prefs} />;
    return <CalendarCard text={m.text} links={prefs.links} cards={prefs.cards} fallback={card}/>;
  }
  const text = feishuPreview(m.text);
  if (!images) return <Md text={text} inline={prefs.inline} links={prefs.links} cards={prefs.cards}
    fallback={<span className="bubble-text">{linked(text, prefs.links)}</span>}/>;
  const parts = text.split("[图片]");
  const used = Math.min(parts.length - 1, images);
  return <>{parts.map((part, i) => <Fragment key={i}>
    {i > 0 && (i <= images ? renderImage(i - 1, prefs.inline) : tr("[图片]"))}
    <Md text={part} inline={prefs.inline} links={prefs.links} cards={prefs.cards} fallback={linked(part, prefs.links)}/>
  </Fragment>)}
    {Array.from({ length: images - used }, (_, i) => renderImage(used + i, prefs.inline))}
  </>;
}
