// List previews may end mid-JSON. Keep ordinary messages and the full thread intact.
export function summarizeCard(text: string) {
  const body = text.replace(/^\[富文本\]\s*/, "").trim();
  if (!body.startsWith("[卡片]")) return body;
  const card = body.slice(4).trim().split("\n", 1)[0];
  const start = card.search(/\{\s*"/);
  const title = (start < 0 ? card : card.slice(0, start)).trim();
  const content = card.match(/"(?:title|content|text)"\s*:\s*"([^"\\]+)"/)?.[1];
  return "[卡片] " + (title || content || "请在飞书查看");
}
