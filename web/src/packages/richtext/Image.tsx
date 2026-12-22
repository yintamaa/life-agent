import { tr } from "@life-agent/language/locale";
import { ArrowUpRight, Image as Picture, RotateCw } from "lucide-react";
import { useState } from "react";

export type Images = {
  /** Only the host can authorize and resolve a workspace reference. */
  imageURL?: (ref: string) => string;
  openImages?: (urls: string[], start: number) => void;
  inline?: boolean;
};

export function localImage(href: string) {
  return href.length <= 2048 && !/[:\\?#\u0000-\u001f\u007f]/.test(href) && !href.startsWith("//") &&
    /\.(?:png|jpe?g|webp|gif)$/i.test(href);
}

export function ImageReference({ alt, href, external, imageURL, openImages, inline, links }: Images & {
  alt: string; href: string; external: string; links?: boolean;
}) {
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [revealed, reveal] = useState(false);
  const label = alt.trim() || tr("图片预览");
  // External links always require a deliberate visit. Never load a tracking
  // pixel or resolve arbitrary relative URLs against the Hub's own origin.
  if (external) return links === false ? <span>{label}</span> :
    <a className="md-image-link" href={external} target="_blank" rel="noopener noreferrer">
      <Picture size={15}/>{label} · {new URL(external).host}<ArrowUpRight size={14}/>
    </a>;
  const local = localImage(href);
  const embedded = href.length <= 6 * 1024 * 1024 && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i.test(href);
  const src = embedded ? href : local && imageURL?.(href);
  if (!src) return <span className="md-image-missing"><Picture size={15}/>{label}
    {local ? <code>{href}</code> : <small>{tr("无法预览此图片")}</small>}</span>;
  if (inline === false && !revealed) return <button type="button" className="md-image-link" onClick={() => reveal(true)}>
    <Picture size={15}/>{tr("查看图片")} · {label}
  </button>;
  if (failed) return <span className="md-image-missing">
    <span role="status">{label} · {tr("图片加载失败")}</span>
    {local && <code>{href}</code>}
    <button type="button" aria-label={tr("重试加载图片 · {0}", label)}
      onClick={() => { retry(n => n + 1); fail(false); }}><RotateCw size={14}/>{tr("重试")}</button>
  </span>;
  const url = attempt && local ? src + (src.includes("?") ? "&" : "?") + "v=" + attempt : src;
  const img = <img key={attempt} src={url} alt={label} loading="lazy" decoding="async" onError={() => fail(true)}/>;
  return openImages ? <button className="md-image" type="button" aria-label={tr("查看大图 · {0}", label)} onClick={e => {
    const list = e.currentTarget.closest(".md")?.querySelectorAll<HTMLImageElement>(".md-image > img");
    const images = Array.from(list ?? []);
    const start = images.findIndex(im => im.parentElement === e.currentTarget);
    if (start < 0) openImages([url], 0);
    else openImages(images.map(im => im.getAttribute("src")!), start);
  }}>{img}{alt && <span>{alt}</span>}</button> : <span className="md-image">{img}</span>;
}
