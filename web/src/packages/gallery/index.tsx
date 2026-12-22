import { tr } from "@life-agent/language/locale";
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "./gallery.css";

export function Gallery({ urls, start, close }: { urls: string[]; start: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<number>();
  const [index, select] = useState(start);
  const [scale, zoom] = useState(1);
  const [failed, fail] = useState(false);
  const cancelClick = () => window.clearTimeout(pending.current);
  const dismiss = () => dialog.current?.close();
  const move = (delta: number) => {
    if (index + delta < 0 || index + delta >= urls.length) return;
    select(index + delta);
    zoom(1);
    fail(false);
  };
  useEffect(() => {
    dialog.current?.showModal();
    return cancelClick;
  }, []);
  return <dialog ref={dialog} className="chat-gallery" aria-label={tr("查看大图")} onClose={close}
    onPointerDownCapture={cancelClick}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}
    onKeyDown={event => {
      cancelClick();
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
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
      {failed ? <p>{tr("图片加载失败")}</p> : <img src={urls[index]} alt={tr("消息大图")} onError={() => fail(true)}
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
