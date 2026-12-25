// Browser shortcuts contain only an origin. Never keep a pairing URL,
// credentials, a session deep link or an address on the direct phone port.
export function webOrigin(input: string): string | undefined {
  const raw = input.trim();
  if (!/^https?:\/\/[^\s@\\/?#]+\/?(?:#\/[^\s?#]*)?$/i.test(raw)) return;
  try {
    const url = new URL(raw);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!local && url.protocol !== "https:") return;
    if (Number(url.port) >= 32160 && Number(url.port) <= 32191) return;
    return url.origin;
  } catch { return; }
}

export type Shortcut = { origin: string; name: string };

export function shortcuts(json: string, current: string): Shortcut[] {
  const result: Shortcut[] = [];
  const seen = new Set([current]);
  const rows: unknown = JSON.parse(json);
  if (!Array.isArray(rows)) throw Error("Invalid shortcuts");
  for (const row of rows) {
    const origin = typeof row?.origin === "string" && webOrigin(row.origin);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    const name = typeof row.name === "string" && row.name.trim().slice(0, 48);
    result.push({ origin, name: name || new URL(origin).host });
  }
  return result;
}
