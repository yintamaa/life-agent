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
  const i = source.search(/\{\s*"/);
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
