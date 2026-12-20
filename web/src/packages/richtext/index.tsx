import { CalendarDays, ChevronDown, Clock3, MapPin } from "lucide-react";
import { Lexer, type MarkedToken, type Token } from "marked";
import { Fragment, memo, type ReactNode } from "react";
import { appointments, type Appointment } from "./calendar";
import { readTable, Table, tableFragment } from "./Table";
import "./richtext.css";

type Options = { links?: boolean; cards?: boolean };
type Props = Options & { text: string; fallback?: ReactNode };

function webLink(href: string) {
  if (!/^https?:\/\/[^\s<>"\\\u0000-\u001f\u007f]+$/i.test(href)) return "";
  try {
    const parsed = new URL(href);
    return parsed.hostname && !parsed.username && !parsed.password ? href : "";
  } catch { return ""; }
}

function Agenda({ entries, source, options }: { entries: Appointment[]; source: string; options: Options }) {
  return <div className="md-agenda">
    {entries.map((entry, i) => {
      const href = options.links !== false && entry.href && webLink(entry.href);
      const body = <>
        <CalendarDays size={17} aria-hidden="true" />
        <span><span className="md-kind">{entry.label}</span><strong>{entry.title}</strong></span>
      </>;
      const inactive = entry.inactive || undefined;
      return !entry.when && !entry.place && !href
        ? <div className="md-event" key={i} data-inactive={inactive}><div className="md-title">{body}</div></div>
        : <details open={options.cards !== false} className="md-event" key={i}>
          <summary className="md-title">{body}<ChevronDown size={15} aria-hidden="true"/></summary>
          {entry.when && <div><Clock3 aria-label="时间" size={14}/><span>{entry.when}</span></div>}
          {entry.place && <div><MapPin aria-label="地点" size={14}/>{entry.place}</div>}
          {href && <a href={href} rel="noopener noreferrer" target="_blank">查看日程 ↗</a>}
        </details>;
    })}
    <details className="md-source"><summary>查看原文</summary><pre className="md-pre">{source}</pre></details>
  </div>;
}

const markdown = (text: string) => Lexer.lex(text, { gfm: true, breaks: true });

// Only construct known React elements. Raw HTML, unsupported links, code and
// tool-like data are inert. The caller can opt out of formatting ordinary chat.
function content({ text, links, cards, fallback }: Props): ReactNode {
  const options = { links, cards };
  const direct = appointments(text);
  if (direct) return <Agenda entries={direct} source={text} options={options}/>;
  if (fallback !== undefined && !/[|]|(?:^|\n)\s*(?:\[(?:日程|预约通知|日历变更)|[~\x60]{3})/.test(text)) return fallback;
  let structured = false;
  function render(tokens: Token[], depth = 0, cell = false): ReactNode {
    if (depth > 40) return tokens.map(t => t.raw).join("");
    const children = (nested: Token[]) => render(nested, depth + 1, cell);
    const inCell = (nested: Token[]) => render(nested, depth + 1, true);
    const element = (t: MarkedToken): ReactNode => {
      switch (t.type) {
        case "space": case "def": return null;
        case "text": return t.tokens ? children(t.tokens) : t.text;
        case "escape": return t.text;
        case "strong": return <strong>{children(t.tokens)}</strong>;
        case "em": return <em>{children(t.tokens)}</em>;
        case "del": return <del>{children(t.tokens)}</del>;
        case "hr": return <hr/>;
        case "br": return <br/>;
        case "html": return /^<br\s*\/?>$/i.test(t.raw) ? <br/> : t.raw;
        case "codespan": return <code className="md-code">{t.text}</code>;
        case "heading": return <p className="md-h"><strong>{children(t.tokens)}</strong></p>;
        case "blockquote": return <blockquote>{children(t.tokens)}</blockquote>;
        case "checkbox": return <input type="checkbox" checked={t.checked} disabled/>;
        case "list_item": return <li>{children(t.tokens)}</li>;
        case "list": return t.ordered ? <ol start={t.start || undefined}>{children(t.items)}</ol> : <ul>{children(t.items)}</ul>;
        case "image": return t.raw;
        case "link": {
          const suffix = t.autolink && t.raw === t.text ? t.text.match(/[，。！？、；：）】」].*$/)?.[0] || "" : "";
          const href = webLink(suffix ? t.href.slice(0, -suffix.length) : t.href);
          if (!href) return t.raw;
          const label = !t.text.trim() || (t.autolink && cell && href.length > 48 && links !== false) ? new URL(href).hostname :
            suffix ? t.text.slice(0, -suffix.length) : children(t.tokens);
          return <>{links === false ? label :
            <a href={href} title={href} target="_blank" rel="noopener noreferrer">{label}</a>}{suffix}</>;
        }
        case "table": {
          structured = true;
          const data = readTable(t);
          return <><Table data={data} render={inCell}/>{data.after && children(markdown(data.after))}</>;
        }
        case "paragraph":
        case "code": {
          // Don't interpret executed code, or a partially streamed code block.
          const lang = t.type === "code" ? (t.lang || "").toLowerCase() : "";
          const complete = t.type !== "code" || /\n {0,3}(?:\x60{3,}|~{3,})\s*$/.test(t.raw);
          const entries = complete && /^(?:json|calendar|text|plaintext)?$/.test(lang) && appointments(t.text);
          if (entries) {
            structured = true;
            return <Agenda entries={entries} source={t.text} options={options}/>;
          }
          if (t.type === "code") {
            if (complete && /^(?:md|markdown)$/.test(lang) && t.text.includes("|")) {
              const inside = markdown(t.text).filter(b => b.type !== "space");
              if (inside.length === 1 && inside[0].type === "table") return children(inside);
            }
            return <pre className="md-pre" data-lang={t.lang || undefined}><code>{t.text}</code></pre>;
          }
          const data = tableFragment(t.text);
          if (data) { structured = true; return <Table data={data} render={inCell}/>; }
          return <p>{children(t.tokens)}</p>;
        }
        default: return null;
      }
    };
    return tokens.map((t, i) => {
      // While "[name](https://..." is still arriving, GFM sees a bare URL.
      // Don't let a click open a half-written destination.
      const incomplete = t.type === "link" && t.autolink && tokens[i - 1]?.raw.endsWith("](");
      return <Fragment key={i}>{incomplete ? t.raw : element(t as MarkedToken)}</Fragment>;
    });
  }
  const result = render(markdown(text));
  return !structured && fallback !== undefined ? fallback : <div className="md">{result}</div>;
}

export const Md = memo(function Md(props: Props) {
  try { return <>{content(props)}</>; }
  catch { return <>{props.fallback ?? <pre className="md-pre">{props.text}</pre>}</>; }
});
