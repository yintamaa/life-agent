// Old Larkx versions appended up to 2,000 characters of JSON to the title.
// Only consume display fields. Never execute card actions or open a partial URL.
type Obj = Record<string, unknown>;
const object = (x: unknown): Obj => x && typeof x === "object" && !Array.isArray(x) ? x as Obj : {};

export function cardLink(value: unknown) {
  const url = typeof value === "string" ? value : object(value).url;
  if (typeof url !== "string" || !/^https?:\/\/[^\s<>\\]+$/i.test(url)) return "";
  try {
    const parsed = new URL(url);
    return parsed.hostname && !parsed.username && !parsed.password ? url.replace(/\(/g, "%28").replace(/\)/g, "%29") : "";
  } catch { return ""; }
}

function visible(node: unknown, depth = 0): string {
  if (depth > 20) return "";
  if (typeof node === "string") return node;
  const n = object(node), p = object(n.property ?? n);
  if (p.visible === false) return "";
  if (n.tag === "br") return "\n";
  if (n.tag === "hr") return "\n——\n";
  const children = [p.fields, p.elements, p.columns, p.actions].find(a => Array.isArray(a) && a.length);
  if (Array.isArray(children)) {
    const inline = ["markdown", "lark_md", "text", "plain_text"].includes(String(n.tag));
    return children.map(child => visible(child, depth + 1)).join(inline ? "" : "\n");
  }
  const lang = object(p.i18nContent);
  const value = p.content || p.text || p.title || p.alt || lang.zh_cn || lang.en_us;
  if (!value) return "";
  const label = visible(value, depth + 1);
  const href = cardLink(p.url || p.href);
  if (href && ["link", "a", "button"].includes(String(n.tag))) return "[" + label.replace(/\]/g, "］") + "](" + href + ")";
  const attrs = object(p.textStyle).attributes;
  return Array.isArray(attrs) && attrs.includes("bold") ? "**" + label + "**" : label;
}

// A truncated archive can still contain complete text leaves. Ignore every
// other field, including callbacks, and indicate that this is only a preview.
function partial(raw: string) {
  const lines: string[] = [];
  for (const m of raw.matchAll(/"tag"\s*:\s*"br"|"content"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
    if (!m[1]) { lines.push("\n"); continue; }
    try { lines.push(JSON.parse(m[1])); } catch { /* incomplete leaf */ }
  }
  return lines.join("").trim();
}

export function feishuCard(text: string) {
  const source = text.replace(/^\[卡片\]\s*/, "").trim().slice(0, 100000);
  const i = source.search(/\{\s*(?:"|$)|<openCardContent\b/);
  const label = (i < 0 ? source : source.slice(0, i)).split("<openCardContent ")[0].trim();
  let [title, ...rest] = label.split("\n");
  let body = rest.join("\n"), tone = "", incomplete = false;
  if (i >= 0) {
    const raw = source.slice(i);
    try {
      const card = object(JSON.parse(raw)), header = object(card.header);
      title = visible(header).trim() || title;
      body = visible(card.body ?? card).trim() || body;
      tone = String(object(header.property ?? header).template || "");
    } catch {
      body = partial(raw);
      incomplete = true;
    }
  }
  if (!tone && /成功|通过|succeed|passed/i.test(title)) tone = "green";
  if (!tone && /失败|异常|failed/i.test(title)) tone = "red";
  return { title: title || "飞书卡片", body, tone, incomplete };
}

function field(value: unknown) {
  if (typeof value !== "string" || /^\s*\[?\s*\{/.test(value)) return "";
  return value.trim().replace(/\s+/g, " ");
}

export type CalendarEvent = {
  label: string; title: string; time: string; location: string; invitation: string; attendees: string[];
};

const calendarHeader = /^\s*(?:\[富文本\]\s*)?\[(日历|日程|日程已更新|日程卡片已失效|日程转让|预约通知)\]\s*(?=\{)/;

export function calendarEvent(text: string): CalendarEvent | undefined {
  const match = calendarHeader.exec(text);
  if (!match) return;
  const raw = text.slice(match[0].length);
  const label = match[1] === "日历" ? "日程" : match[1];
  const fallback: CalendarEvent = { label, title: "请在飞书中查看详情", time: "", location: "", invitation: "", attendees: [] };
  if (raw.length > 100000) return fallback;
  try {
    const event = object(JSON.parse(raw));
    const elements = object(object(event.contents).elements);
    const content = (name: string) => field(object(object(elements[name]).property).content);
    const title = field(event.summary) || content("summary_content") || field(event.title);
    const time = content("time_content");
    const location = field(event.location) || content("location_content");
    const invitation = field(object(object(object(object(event.title).elements).title).property).content);
    const ids = object(elements.attendees_content).child_ids;
    const attendees = Array.isArray(ids) ? ids.filter(id => typeof id === "string").map(content).filter(Boolean) : [];
    return { label, title: title || invitation || fallback.title, time, location, invitation: title && title !== invitation ? invitation : "", attendees };
  } catch {
    return fallback;
  }
}

export function isMessageCard(text: string, type?: string) {
  return text.startsWith("[卡片]") || (type === "card" &&
    !/^\[(?:日历|日程|富文本|合并转发|群分享|图片|表情包|贴纸|表情|视频|文件|语音|[A-Z_0-9]+类型消息)\]/.test(text));
}

export function messageText(text: string, type?: string): string {
  const body = text.replace(/^\[富文本\]\s*/, "");
  const event = calendarEvent(body);
  if (event) {
    const people = event.attendees.length ? "参与者：" + event.attendees.join("、") : "";
    return `[${event.label}] ` + [event.title, event.time, event.location, event.invitation, people].filter(Boolean).join("\n");
  }
  if (isMessageCard(body, type)) {
    const card = feishuCard(body);
    return "[卡片] " + card.title + (card.body ? "\n" + card.body : "");
  }
  if (/^\[GENERAL_CALENDAR类型消息\]$/.test(body)) return "[日程] 请在飞书中查看详情";
  if (body === "[FOLDER类型消息]") return "[文件夹]";
  if (/^\[[A-Z_0-9]+类型消息\]$/.test(body)) return "请在飞书中查看此消息";
  if (body.startsWith("[合并转发]")) {
    return body.replace(/\[(?:卡片|日历|日程|图片|表情包|群分享|视频|文件|语音)\].*/g, line => messageText(line));
  }
  if (/^\[(?:表情包|贴纸|表情)\].*(?:stickerId|key)=/i.test(body)) return "[表情包]";
  const attachment = /^(\[(?:图片|语音|视频|文件|群分享)\])\s*([\s\S]*)$/.exec(body);
  if (!attachment) return body;
  const metadata = /(?:^|[,，\s(（])(?:chat_?id|(?:image|file|audio|video|media|voice)?_?key)=/i;
  const label = attachment[2].split(metadata, 1)[0].trim().replace(/[,，]$/, "");
  return attachment[1] + (label ? " " + label : "");
}

export function messageSummary(text: string, type?: string) {
  const readable = messageText(text, type).trim();
  if (!readable.startsWith("[卡片]") && !readable.startsWith("[日程]")) return readable;
  return readable.split("\n", 1)[0].replace(/\*\*/g, "").replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1");
}
