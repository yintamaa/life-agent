import { tr, useLanguage } from "@life-agent/language";
import { CalendarDays, ChevronDown, Clock3, MapPin, Users } from "lucide-react";
import { Lexer, type MarkedToken, type Token } from "marked";
import { Fragment, memo, type ReactNode } from "react";
import { ImageReference, localImage, type Images } from "./Image";
import { appointments, type Appointment } from "./calendar";
import { readTable, Table, tableFragment, tableHeading } from "./Table";
import "./richtext.css";

type Options = { links?: boolean; cards?: boolean };
type Props = Options & Images & { text: string; fallback?: ReactNode };

function webLink(href: string) {
  if (!/^https?:\/\/[^\s<>"\\\u0000-\u001f\u007f]+$/i.test(href)) return "";
  try {
    const parsed = new URL(href);
    return parsed.hostname && !parsed.username && !parsed.password ? href : "";
  } catch { return ""; }
}

export function Agenda({ entries, source, options, heading }: { entries: Appointment[]; source?: string; options: Options; heading?: string }) {
  return <div className="md-agenda">
    {heading && <p>{heading}</p>}
    {entries.map((entry, i) => {
      const href = options.links !== false && entry.href && webLink(entry.href);
      const body = <>
        <CalendarDays size={17} aria-hidden="true" />
        <span><span className="md-kind">{tr(entry.label)}</span><strong>{entry.title}</strong></span>
      </>;
      const inactive = entry.inactive || undefined;
      return !entry.when && !entry.place && !entry.attendees?.length && !href
        ? <div className="md-event" key={i} data-inactive={inactive}><div className="md-title">{body}</div></div>
        : <details open={options.cards !== false} className="md-event" key={i}>
          <summary className="md-title">{body}<ChevronDown size={15} aria-hidden="true"/></summary>
          {entry.when && <div><Clock3 aria-label={tr("时间")} size={14}/><span>{entry.when}</span></div>}
          {entry.place && <div><MapPin aria-label={tr("地点")} size={14}/>{entry.place}</div>}
          {!!entry.attendees?.length && <div><Users aria-hidden size={14}/><span>{tr("参与者 ·")} {entry.attendees.join("、")}</span></div>}
          {href && <a href={href} rel="noopener noreferrer" target="_blank">{tr("查看日程 ↗")}</a>}
        </details>;
    })}
    {source && <details className="md-source"><summary>{tr("查看原文")}</summary><pre className="md-pre">{source}</pre></details>}
  </div>;
}

// Calendar data sometimes follows a short introduction with no blank line.
// A legacy card can also place the title on the same line as its JSON.
function agenda(source: string, options: Options, card = false) {
  const text = source.replace(/^\[卡片\]\s*/, "");
  const boundary = card || text !== source ? text.search(/\{\s*"/) : text.search(/\r?\n(?=[{\[])/);
  const lead = boundary > 0 && boundary <= 200 ? text.slice(0, boundary).trim() : "";
  const heading = /^(?:#|>)|[\r\n`~{\[]/.test(lead) ? "" : lead;
  const entries = appointments(heading ? text.slice(boundary) : text);
  return entries && <Agenda entries={entries} source={source} options={options} heading={heading}/>;
}

// A non-calendar card belongs to the host's own renderer. Its JSON may
// contain private metadata, so never pass it to the Markdown lexer.
export function CalendarCard({ text, fallback, links, cards }: Props) {
  return agenda(text, { links, cards }, true) ?? fallback;
}

/** A plain-text summary for lists and quote labels. Never alters the original. */
export function richPreview(text: string): string | undefined {
  const start = text.slice(0, 512).trimStart();
  try {
    const heading = tableHeading(start);
    if (heading) return tr("[表格]") + " " + heading;
    // A short introduction often precedes the first image or table. A clipped
    // preview still has the image label, but may lack the closing parenthesis.
    const media = /!\[([^\]\r\n]*)\]\(|\n[ \t]*(?=\|)/.exec(start);
    if (media) {
      const lead = start.slice(0, media.index);
      // Leave code examples, escaped syntax and structured messages alone.
      if (!/[\x60\\{\[]|~~~/.test(lead)) {
        const intro = lead.trim().replace(/^#{1,6}\s+/, "").replace(/\s+/g, " ");
        if (media[1] !== undefined) return [intro, tr("[图片]"), media[1]].filter(Boolean).join(" ");
        const columns = tableHeading(start.slice(media.index + media[0].length));
        if (columns) return [intro, tr("[表格]"), columns].filter(Boolean).join(" ");
      }
    }
    const body = start.replace(/^`{3}(?:json|calendar|text)[ \t]*\r?\n/i, "").replace(/\r?\n`{3}\s*$/, "");
    const entries = appointments(body);
    if (entries) {
      const first = entries[0];
      return "[" + first.label + "] " + [first.title, first.when].filter(Boolean).join(" · ");
    }
    // A truncated Feishu event can be identified, but its times are unreliable.
    const title = /^\{\s*"summary"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"start_time"\s*:\s*\{/.exec(body);
    if (title) return tr("[日程]") + " " + JSON.parse(title[1]);
  } catch { /* Incomplete or unknown formats use the host's normal text preview. */ }
}

const markdown = (text: string) => Lexer.lex(text, { gfm: true, breaks: true });

// Only construct known React elements. Raw HTML, unsupported links, code and
// tool-like data are inert. The caller can opt out of formatting ordinary chat.
function content({ text, links, cards, fallback, ...images }: Props): ReactNode {
  const options = { links, cards };
  const direct = agenda(text, options);
  if (direct) return direct;
  if (fallback !== undefined && !text.includes("![") && !(images.imageURL && text.includes("](")) && !/[|]|(?:^|\n)\s*(?:\[(?:日程|预约通知|日历变更)|[~\x60]{3})/.test(text)) return fallback;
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
        case "image":
          structured = true;
          return <ImageReference key={t.href} {...images} href={t.href} alt={t.text} links={links} external={webLink(t.href)}/>;
        case "link": {
          const suffix = t.autolink && t.raw === t.text ? t.text.match(/[，。！？、；：）】」].*$/)?.[0] || "" : "";
          const href = webLink(suffix ? t.href.slice(0, -suffix.length) : t.href);
          if (!href && images.imageURL && localImage(t.href) && links !== false) {
            structured = true;
            return <ImageReference key={t.href} {...images} href={t.href} alt={t.text} external=""/>;
          }
          if (!href) return t.raw;
          // Keep a linked thumbnail and its destination separately operable.
          if (t.tokens.some(token => token.type === "image")) {
            return <>{children(t.tokens)}{links !== false && <a href={href} target="_blank" rel="noopener noreferrer">{tr("打开原链接")} ↗</a>}</>;
          }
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
          const event = complete && /^(?:json|calendar|text|plaintext)?$/.test(lang) && agenda(t.text, options);
          if (event) {
            structured = true;
            return event;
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
  useLanguage();
  try { return <>{content(props)}</>; }
  catch { return <>{props.fallback ?? <pre className="md-pre">{props.text}</pre>}</>; }
});
