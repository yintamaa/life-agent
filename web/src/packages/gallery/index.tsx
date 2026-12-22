import { tr } from "@life-agent/language/locale";
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import "./gallery.css";

// Push on the tap only, so Android Back dismisses the picture before the
// conversation. Do not put any image URLs in the browser history.
export function useGallery() {
  const id = useId();
  const [gallery, set] = useState<{ urls: string[]; start: number }>();
  useEffect(() => {
    if (!gallery) return;
    const back = () => set(undefined);
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      if (history.state?.imageViewer === id) history.back();
    };
  }, [gallery, id]);
  return {
    gallery,
    show(urls: string[], start: number) {
      if (window.matchMedia?.("(pointer: coarse)").matches && !history.state?.imageViewer) {
        history.pushState({ ...history.state, imageViewer: id }, "");
      }
      set({ urls, start });
    },
    close() { set(undefined); },
  };
}

export function Gallery({ urls, start, close }: { urls: string[]; start: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<number>();
  const [index, select] = useState(start);
  const [scale, zoom] = useState(1);
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const url = urls[index];
  const src = attempt && url.startsWith("/") ? url + (url.includes("?") ? "&" : "?") + "retry=" + attempt : url;
  const cancelClick = () => window.clearTimeout(pending.current);
  const dismiss = () => dialog.current?.close();
  const move = (delta: number) => {
    if (index + delta < 0 || index + delta >= urls.length) return;
    select(index + delta);
    retry(0);
    zoom(1);
    fail(false);
  };
  useEffect(() => {
    dialog.current?.showModal();
    return cancelClick;
  }, []);
  return <dialog ref={dialog} className="chat-gallery" aria-label={tr("查看大图")}
    onClose={event => { event.stopPropagation(); close(); }}
    onPointerDownCapture={cancelClick}
    onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) dismiss(); }}
    onKeyDown={event => {
      event.stopPropagation();
      cancelClick();
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
      }
      if (event.key === "ArrowLeft") move(-1);
      if (event.key === "ArrowRight") move(1);
    }}>
    <button type="button" className="gallery-close" aria-label={tr("关闭大图")} title={tr("关闭大图 (Esc)")} onClick={dismiss}><X size={22} /></button>
    <div className="gallery-stage" key={index} onClick={event => {
      cancelClick();
      if (event.target !== event.currentTarget && !failed) {
        if (event.detail < 2) pending.current = window.setTimeout(dismiss, 320);
      } else dismiss();
    }}>
      {failed ? <p role="status">{tr("图片加载失败")} <button type="button" onClick={event => {
        event.stopPropagation();
        retry(n => n + 1); fail(false);
      }}>{tr("重试")}</button></p> : <img key={attempt} src={src} alt={tr("消息大图")} onError={() => fail(true)}
        style={{ maxWidth: scale * 92 + "vw", maxHeight: scale * 82 + "dvh", width: scale > 1 ? scale * 92 + "vw" : "auto" }}
        onDoubleClick={() => { cancelClick(); zoom(scale === 1 ? 2 : 1); }} />}
    </div>
    <footer>
      <button type="button" aria-label={tr("上一张")} disabled={!index} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
      <span>{index + 1} / {urls.length}</span>
      <button type="button" aria-label={tr("下一张")} disabled={index + 1 === urls.length} onClick={() => move(1)}><ChevronRight size={18} /></button>
      <button type="button" aria-label={tr("缩小")} disabled={scale <= 1} onClick={() => zoom(scale - .5)}><ZoomOut size={17} /></button>
      <button type="button" aria-label={tr("放大")} disabled={scale >= 3} onClick={() => zoom(scale + .5)}><ZoomIn size={17} /></button>
      <a aria-label={tr("下载原图")} download={tr("图片-") + (index + 1)} href={urls[index]}><Download size={17} /></a>
    </footer>
  </dialog>;
}
