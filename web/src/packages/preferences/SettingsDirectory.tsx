import { tr } from "@life-agent/language/locale";
import { useRef, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight, Search, X } from "lucide-react";
import "./directory.css";

export type SettingLink = {
  title: string; icon: ReactNode; href: string; hint: string; external?: boolean;
  keywords?: string; fields?: string[]; badge?: string;
};
export type Category = { title: string; links: SettingLink[]; compact?: boolean };

export function filterCategories(categories: Category[], query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return categories;
  return categories.map(category => ({
    ...category,
    links: category.links.flatMap(link => {
      const hits = (text: string) => text.toLowerCase().includes(term);
      const field = link.fields?.find(hits);
      if (field) return [{...link, hint: field}];
      return [category.title, link.title, link.hint, link.keywords || ""].some(hits) ? [link] : [];
    }),
  })).filter(category => category.links.length);
}

export function SettingsDirectory({ categories, query, setQuery, open }: {
  categories: Category[]; query: string; setQuery: (value: string) => void; open: (target: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const results = filterCategories(categories, query);
  function clear() { setQuery(""); input.current?.focus(); }
  return <div className="pref-index">
    <div className="pref-search">
      <Search size={17} aria-hidden/>
      <input ref={input} aria-label={tr("搜索设置")} placeholder={tr("搜索设置")} value={query} autoComplete="off"
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") clear();
          if (e.key === "Enter" && query.trim() && results.length === 1 && results[0].links.length === 1) {
            const link = results[0].links[0];
            if (!link.external) open(link.href);
          }
        }}/>
      {query && <button type="button" aria-label={tr("清空搜索")} onClick={clear}><X size={17}/></button>}
    </div>
    {results.map(category => <section key={category.title} className={category.compact && !query.trim() ? "pref-compact" : undefined}>
      <h2>{category.title}</h2>
      <div className="pref-group">
        {category.links.map(link =>
          <a key={link.href} href={link.href} target={link.external ? "_blank" : undefined}
            rel={link.external ? "noopener noreferrer" : undefined}
            onClick={e => {
              if (link.external || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              open(link.href);
            }}>
            <span className="pref-icon" aria-hidden>{link.icon}</span>
            <span className="pref-copy">
              <span>{link.title}{link.badge && <em>{link.badge}</em>}</span>
              <small>{link.hint}</small>
            </span>
            {link.external ? <ArrowUpRight size={17} aria-label={tr("在新标签页打开")}/> : <ChevronRight size={17} aria-hidden/>}
          </a>)}
      </div>
    </section>)}
    {!results.length && <div className="pref-empty" role="status">{tr("没有找到相关设置")}
      <button type="button" onClick={clear}>{tr("查看全部设置")}</button>
    </div>}
  </div>;
}
