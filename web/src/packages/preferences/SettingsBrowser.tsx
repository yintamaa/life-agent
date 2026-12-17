import { useRef, useState, type ReactNode } from "react";
import "./browser.css";

type Category = {
  id: string;
  title: string;
  hint: string;
  icon: ReactNode;
  content: ReactNode;
};

export function SettingsBrowser({ categories, selected, open }: {
  categories: [Category, ...Category[]];
  selected: string | null;
  open: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const current = categories.find(c => c.id === selected);
  const active = current ?? categories[0];
  const results = categories.filter(c => (c.title + " " + c.hint).toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="pref-browser" data-detail={!!current}>
    <nav aria-label="设置分类">
      <h1>设置</h1>
      <input type="search" ref={search} aria-label="搜索设置" placeholder="搜索设置" value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (!e.nativeEvent.isComposing && e.key === "Enter" && results.length) open(results[0].id);
        }}/>
      {results.map(c => <button key={c.id} aria-current={active === c ? "page" : undefined}
        onClick={() => open(c.id)}>
        {c.icon}<span>{c.title}<small>{c.hint}</small></span>
      </button>)}
      {!results.length && <p role="status">没有匹配的设置</p>}
    </nav>
    <div className="pref-detail" key={active.id}>
      <button className="pref-back" onClick={() => {
        open(null);
        requestAnimationFrame(() => search.current?.focus());
      }}>‹ 设置</button>
      <h2>{active.title}</h2>
      {active.content}
    </div>
  </div>;
}
