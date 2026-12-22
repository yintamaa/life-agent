import { tr } from "@life-agent/language/locale";
import { Check, Copy, LayoutList, Table2 } from "lucide-react";
import { Lexer, type Token, type Tokens } from "marked";
import { useEffect, useState, type ReactNode } from "react";

type Cell = Tokens.TableCell;
type TableData = {
  header: Cell[];
  rows: Cell[][];
  raw: string;
  after?: string;
};

function plain(tokens: Token[]): string {
  return tokens.map(t => {
    if (t.type === "br" || (t.type === "html" && /^<br\s*\/?>$/i.test(t.raw))) return " ";
    if ("tokens" in t && t.tokens) return plain(t.tokens);
    return "text" in t ? t.text : t.raw;
  }).join("");
}

// Inbox previews are often cut off in the first row. Use only complete
// headings and the separator, never part of a link or an inferred row count.
export function tableHeading(text: string) {
  if (!text.includes("|")) return;
  const [first, second] = text.split(/\r?\n/, 2);
  if (!first.includes("|") || !second || !/^[ |:-]+$/.test(second)) return;
  const token = Lexer.lex(first + "\n" + second, { gfm: true })[0];
  if (token?.type !== "table" || token.header.length < 2) return;
  return token.header.map((cell: Cell) => plain(cell.tokens)).filter(Boolean).join(" · ");
}

// A code span, escaped pipe or link target can contain a literal pipe.
// Re-tokenize only ambiguous rows instead of silently discarding extra cells.
function cells(line: string): Cell[] {
  const parts = [""];
  for (const token of Lexer.lexInline(line.trim())) {
    const split = token.type === "text" ? token.raw.split("|") : [token.raw];
    parts[parts.length - 1] += split[0];
    parts.push(...split.slice(1));
  }
  if (parts[0] === "") parts.shift();
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.map(value => {
    const text = value.trim();
    return { text, tokens: Lexer.lexInline(text), header: false, align: null };
  });
}

export function readTable(token: Tokens.Table): TableData {
  const lines = token.raw.trimEnd().split("\n");
  const rows: Cell[][] = [];
  for (const [i, row] of token.rows.entries()) {
    const line = lines[i + 2]?.trim() || "";
    if (!line.includes("|")) break; // a trailing sentence isn't a one-cell row
    const count = line.split("|").length - Number(line.startsWith("|")) - Number(line.endsWith("|"));
    if (count > token.header.length || line.includes("\\|")) {
      const repaired = cells(line);
      if (repaired.length !== token.header.length) break;
      rows.push(repaired);
    } else rows.push(row);
  }
  const boundary = rows.length + 2;
  return { header: token.header, rows, raw: lines.slice(0, boundary).join("\n"), after: lines.slice(boundary).join("\n") };
}

// A copied selection can start inside the first link and end inside the
// final note. Require matching columns and a genuine row boundary ("|\n|").
export function tableFragment(text: string): TableData | undefined {
  if (!/\|\s*\n\s*\|/.test(text)) return;
  const lines = text.split("\n");
  const clippedLink = /^https?:\/\/\S+\)\s*\|/i.test(text);
  if (!lines.every((line, i) => (line.trimStart().startsWith("|") || (!i && clippedLink)) &&
    (line.trimEnd().endsWith("|") || (i === lines.length - 1 && clippedLink)) && !/^[\s|:-]+$/.test(line))) return;
  const rows = lines.map(cells);
  if (rows[0].length < 2 || rows.some(row => row.length !== rows[0].length)) return;
  // A selection starting at a Markdown destination can retain the closing
  // delimiter. Only remove a separate ")" token, never part of the URL.
  const first = rows[0][0].tokens;
  if (clippedLink && first.length === 2 && first[0].type === "link" && first[0].autolink && first[1].raw === ")") {
    first.pop();
  }
  return { rows, header: [], raw: text };
}

const numeric = /^(?:[¥￥$€£] *|[+-])?\d[\d,]*(?:\.\d+)?(?:%|元|万|亿)?$/;
function spreadsheet(rows: Cell[][]) {
  return rows.map(row => row.map(cell => {
    const value = plain(cell.tokens).replace(/[\r\n\t]+/g, " ").trim();
    // Plain text from a conversation should not become a spreadsheet formula.
    return /^[=+@-]/.test(value) && !numeric.test(value) ? "'" + value : value;
  }).join("\t")).join("\n");
}

export function Table({ data, render }: { data: TableData; render: (tokens: Token[]) => ReactNode }) {
  const { header, rows, raw } = data;
  const [wide, setWide] = useState(false);
  const [copy, setCopy] = useState<"idle" | "done" | "manual">("idle");
  useEffect(() => {
    if (copy !== "done") return;
    const timer = setTimeout(() => setCopy("idle"), 1800);
    return () => clearTimeout(timer);
  }, [copy]);
  const labels = header.map(h => plain(h.tokens));
  const numbers = (header.length ? header : rows[0]).map((_, i) =>
    rows.length > 0 && rows.every(row => numeric.test(plain(row[i].tokens).trim())));
  const canStack = labels.length > 2 && labels.every(Boolean) && rows.length > 0;
  const values = () => spreadsheet(header.length ? [header, ...rows] : rows);
  const copyRows = async () => {
    try { await navigator.clipboard.writeText(values()); setCopy("done"); }
    catch { setCopy("manual"); }
  };
  const row = (cells: Cell[], heading = false) => cells.map((cell, i) => {
    const align = header[i]?.align || (numbers[i] ? "right" : "left");
    return heading
      ? <th key={i} scope="col" data-align={align}>{render(cell.tokens)}</th>
      : <td key={i} data-align={align} data-number={numbers[i] || undefined}>
          {canStack && <span className="md-label" aria-hidden="true">{labels[i]}</span>}
          <span>{render(cell.tokens)}</span>
        </td>;
  });

  return <div className="md-grid">
    <div className="md-scroll" role="region" tabIndex={0} aria-label={labels.join("、") || tr("表格")}>
      <table className={canStack && !wide ? "md-stack" : undefined}>
        {header.length > 0 && <thead><tr>{row(header, true)}</tr></thead>}
        <tbody>{rows.map((r, i) => <tr key={i}>{row(r)}</tr>)}</tbody>
      </table>
    </div>
    <div className="md-tools">
      {canStack && <button className="md-switch" type="button" onClick={() => setWide(!wide)}>
        {wide ? <><LayoutList size={14}/>{tr("列表")}</> : <><Table2 size={14}/>{tr("表格")}</>}
      </button>}
      <button type="button" onClick={copyRows} title={tr("复制各列，可粘贴到电子表格")} aria-live="polite">
        {copy === "done" ? <><Check size={14}/>{tr("已复制")}</> : <><Copy size={14}/>{tr("复制表格")}</>}
      </button>
      <details className="md-source"><summary>{tr("查看原文")}</summary><pre className="md-pre">{raw}</pre></details>
    </div>
    {copy === "manual" && <label className="md-manual">{tr("无法访问剪贴板，请手动复制")}
      <textarea readOnly autoFocus onFocus={e => e.currentTarget.select()} value={values()} />
    </label>}
  </div>;
}
