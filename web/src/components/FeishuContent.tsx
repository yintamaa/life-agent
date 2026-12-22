import { cardLink, feishuCard } from "../lib/feishuCard";
import { Fragment, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CheckCheck, ChevronDown, FileText, Image as ImageIcon, Link2, PanelsTopLeft, SlidersHorizontal, Smile, X } from "lucide-react";
import { inlineEmotions } from "../lib/feishuEmoji";
import { createSafePrefStore } from "../packages/settings-guard";
import { ConfirmGuard } from "../packages/settings-guard/ConfirmGuard";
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
const blockFlagKey = "life-agent.feishu.receipts-blocked.v1";

function parseFeishuPreferences(raw: unknown): Preferences {
  const result = { ...defaults };
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  for (const [key] of options) if (typeof record[key] === "boolean") result[key] = record[key] as boolean;
  result.receipts = record.receipts === true;
  return result;
}

const feishuStore = createSafePrefStore<Preferences>({
  storageKey,
  blockFlagKey,
  defaults,
  parse: parseFeishuPreferences,
  protectedKeys: ["receipts"],
});

let storageListenerCount = 0;
function onStorage(event: StorageEvent) {
  if (!event.key || event.key === storageKey) feishuStore.receiveStorage(event.newValue);
}
function subscribe(fn: () => void) {
  const unsub = feishuStore.subscribe(fn);
  storageListenerCount++;
  if (storageListenerCount === 1 && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    unsub();
    storageListenerCount--;
    if (storageListenerCount === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}
export const useFeishuDisplay = () => useSyncExternalStore(subscribe, () => feishuStore.snapshot().effective);

export function FeishuSettings({ inline = false }: { inline?: boolean }) {
  const snap = useSyncExternalStore(subscribe, feishuStore.snapshot);
  const prefs = snap.effective;
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const receiptsInput = useRef<HTMLInputElement>(null);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [statusNote, setStatusNote] = useState("");
  const atDefault = feishuStore.isDefault() && !snap.saveFailed;

  const applyChange = (value: Preferences, note = "") => {
    const saved = feishuStore.update(value);
    setStatusNote(saved ? note : "");
  };

  const closeDialog = () => {
    setConfirmEnable(false);
    if (dialog.current?.open) dialog.current.close();
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const fields = <div className="feishu-options">
    <p>勾选后在聊天中直接显示。取消勾选不会删除消息，图片仍可点开查看。</p>
    {options.map(([key, label, Icon]) => <label key={key}>
      <Icon size={16} /><span>{label}</span>
      <input type="checkbox" checked={prefs[key]} onChange={e => applyChange({ ...snap.desired, [key]: e.target.checked })} />
    </label>)}
    <label>
      <CheckCheck size={16} /><span>向飞书同步已读</span>
      <input
        ref={receiptsInput}
        type="checkbox"
        checked={prefs.receipts}
        onChange={e => {
          if (e.target.checked) {
            setConfirmEnable(true);
          } else {
            setConfirmEnable(false);
            applyChange({ ...snap.desired, receipts: false }, "已关闭飞书已读同步");
          }
        }}
      />
    </label>
    <p>开启后，在本机从列表点开飞书会话，会将聊天标为已读至已加载的最新来信，对方可见。后台同步和 AI 分拣不会上报。关闭后无法撤回已发送的回执。</p>
    {snap.saveFailed && <div className="sg-banner sg-banner-alert" role="alert">
      <span>{snap.pausedProtected || !snap.desired.receipts
        ? "未能保存到浏览器存储：已暂停向飞书同步已读，避免刷新后误发回执。允许存储后可重试保存。"
        : "未能保存到浏览器存储：显示偏好仅在当前页面生效，已读同步保持暂停。"}</span>
      <div className="sg-banner-actions">
        <button type="button" onClick={() => {
          if (feishuStore.retrySave()) setStatusNote("已保存到此浏览器");
        }}>重试保存</button>
      </div>
    </div>}
    {snap.externalChanged && <div className="sg-banner sg-banner-warn" role="status">
      <span>其他标签页更新了飞书设置；为保护当前未保存选择，未自动覆盖。</span>
      <div className="sg-banner-actions">
        <button type="button" onClick={() => {
          feishuStore.acceptExternal();
          setStatusNote("已同步其他标签页设置");
        }}>采用其他标签页设置</button>
      </div>
    </div>}
    <div>
      <small role="status">{statusNote || (snap.saveFailed ? "当前未确认持久化" : "自动保存到此浏览器")}</small>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-disabled={atDefault || undefined}
        onClick={() => {
          if (atDefault) return;
          applyChange(defaults, "已恢复默认设置");
        }}
      >恢复默认</button>
    </div>
    {confirmEnable && <ConfirmGuard
      title="开启向飞书同步已读？"
      body="开启后，只要在本机点开飞书会话就会上报已读回执，对方可见且无法撤回。若浏览器存储不可写入，系统仍会暂停外发直到保存成功。"
      cancelLabel="取消"
      returnFocusTo={receiptsInput.current}
      onCancel={() => setConfirmEnable(false)}
      actions={[{
        label: "确认开启",
        tone: "danger",
        onSelect: () => {
          setConfirmEnable(false);
          applyChange({ ...snap.desired, receipts: true }, "已开启飞书已读同步");
        },
      }]}
    />}
  </div>;
  if (inline) return <details className="feishu-settings">
    <summary><SlidersHorizontal size={15} />飞书内容<ChevronDown size={14} /></summary>{fields}
  </details>;
  return <>
    <button ref={trigger} type="button" className="btn btn-ghost" aria-label="飞书内容" title="飞书内容" aria-haspopup="dialog" onClick={() => {
      setStatusNote("");
      dialog.current?.showModal();
    }}>
      <SlidersHorizontal size={15} /><span className="btn-label">飞书内容</span>
    </button>
    <dialog
      ref={dialog}
      className="modal handoff template-editor feishu-dialog"
      aria-label="飞书内容"
      onKeyDown={e => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") e.stopPropagation();
      }}
      onCancel={e => {
        e.preventDefault();
        if (!confirmEnable) closeDialog();
      }}
    >
      <div className="handoff-head">飞书内容<button type="button" className="handoff-x" aria-label="关闭" onClick={closeDialog}><X size={16} /></button></div>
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
export function feishuPreview(text: string) {
  if (text.startsWith("[卡片]")) {
    const { title, body } = feishuCard(text);
    return "[卡片] " + title + (body ? "\n" + body : "");
  }
  return inlineEmotions(text).replace(/^\[图片\]\s*imageKey=.*/s, "[图片]")
    .replace(/^\[(?:表情包|贴纸|表情)\].*(?:[Kk]ey|[Ii]d)=.*/s, "[表情包]")
    .replace(/^(\[(?:语音|视频|文件)\].*?)[,， ]+\w*[Kk]ey=.*/s, "$1");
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
      {rows.map((line, i) => line === "——" ? <hr key={i} /> : <p key={i}>{cardLine(line, prefs.links)}</p>)}
      {card.incomplete && <small>历史卡片仅保留了部分内容</small>}
      {!rows.length && !card.incomplete && <small>原消息未提供可预览的正文</small>}
    </div>
  </details>;
}

export function FeishuBody({ message: m, prefs, images, renderImage }: {
  message: Message; prefs: Preferences; images: number; renderImage: (i: number, enabled: boolean) => ReactNode;
}) {
  const sticker = m.type === "sticker";
  if (sticker || m.type === "image") {
    if (!images) return <span className="im-unavailable">{sticker ? "表情包" : "图片"} · 暂无可用预览</span>;
    return <>{Array.from({ length: images }, (_, i) => renderImage(i, sticker ? prefs.stickers : prefs.images))}</>;
  }
  if (m.type === "card" || m.text.startsWith("[卡片]")) {
    return <MessageCard text={m.text} prefs={prefs} />;
  }
  const text = feishuPreview(m.text).replace(/^\[富文本\]\s*/, "");
  if (!images) return <span className="bubble-text">{linked(text, prefs.links)}</span>;
  const parts = text.split("[图片]");
  const used = Math.min(parts.length - 1, images);
  return <>{parts.map((part, i) => <Fragment key={i}>
    {i > 0 && (i <= images ? renderImage(i - 1, prefs.inline) : "[图片]")}
    {linked(part, prefs.links)}
  </Fragment>)}
    {Array.from({ length: images - used }, (_, i) => renderImage(used + i, prefs.inline))}
  </>;
}
