import { tr, locale } from "@life-agent/language/locale";
export type Tokens = {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
};
export type Totals = Tokens & { records: number; reported: number; priced: number; cost_usd: number };
export type Bucket = Totals & {
  day: string; hour: number; runtime: string; model: string; node: string; workspace: string;
};
export type UsageReport = { as_of: string; days: string[]; rows: Bucket[] };
export const groupNames = { runtime: "工具", model: "模型", workspace: "项目", node: "电脑", hour: "时段" };
export type Group = keyof typeof groupNames;
export const total = (counts: Tokens) => counts.input_tokens + counts.output_tokens;
export const count = (value: number) => value.toLocaleString(locale());
export const price = (value: number) => value > 0 && value < 0.0001 ? "< $0.0001" :
  value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });

export function parts(counts: Tokens) {
  return [
    [tr("新输入"), counts.input_tokens - counts.cached_input_tokens - counts.cache_write_input_tokens, "var(--accent)"],
    [tr("缓存读取"), counts.cached_input_tokens, "var(--ok)"],
    [tr("缓存写入"), counts.cache_write_input_tokens, "var(--warn)"],
    [tr("输出"), counts.output_tokens, "var(--run)"],
  ] as const;
}

export function sum(rows: Totals[]): Totals {
  const result: Totals = { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0,
    reported: 0, records: 0, priced: 0, cost_usd: 0 };
  for (const row of rows) {
    result.input_tokens += row.input_tokens;
    result.output_tokens += row.output_tokens;
    result.cached_input_tokens += row.cached_input_tokens;
    result.cache_write_input_tokens += row.cache_write_input_tokens;
    result.reported += row.reported;
    result.records += row.records;
    result.priced += row.priced;
    result.cost_usd += row.cost_usd;
  }
  return result;
}

export function breakdown(rows: Bucket[], group: Group, names: Record<string, string>) {
  const groups = new Map<string, Bucket[]>();
  for (const row of rows) {
    const key = group === "workspace" ? JSON.stringify([row.node, row.workspace]) : String(row[group]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  return Array.from(groups, ([key, entries]) => {
    const first = entries[0];
    const label = group === "hour" ? `${key.padStart(2, "0")}:00 – ${key.padStart(2, "0")}:59`
      : group === "workspace" ? `${first.workspace || tr("未记录项目")} · ${first.node || tr("未知电脑")}`
      : group === "runtime" && Object.prototype.hasOwnProperty.call(names, key) ? names[key] : key || tr("未记录{0}", tr(groupNames[group]));
    return { key, label, stats: sum(entries) };
  }).sort((left, right) => total(right.stats) - total(left.stats) || right.stats.records - left.stats.records);
}
