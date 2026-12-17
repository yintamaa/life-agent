import { ChevronLeft, ChevronRight, Download, FileText, Image as ImageIcon, Paperclip, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, newOpKey } from "../api";

export function Gallery({ urls, start, close }: { urls: string[]; start: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, select] = useState(start);
  const [scale, zoom] = useState(1);
  const [failed, fail] = useState(false);
  const move = (delta: number) => {
    if (index + delta < 0 || index + delta >= urls.length) return;
    select(index + delta);
    zoom(1);
    fail(false);
  };
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="chat-gallery" aria-label="查看大图" onClose={close}
    onKeyDown={e => {
      if (e.key === "ArrowLeft") move(-1);
      if (e.key === "ArrowRight") move(1);
    }}>
    <div className="gallery-stage" key={index} onClick={e => { if (e.target === e.currentTarget) close(); }}>
      {failed ? <p>图片加载失败</p> : <img src={urls[index]} alt="消息大图" onError={() => fail(true)}
        style={{ maxWidth: scale * 92 + "vw", maxHeight: scale * 82 + "dvh", width: scale > 1 ? scale * 92 + "vw" : "auto" }}
        onDoubleClick={() => zoom(scale === 1 ? 2 : 1)} />}
    </div>
    <footer>
      <button aria-label="上一张" disabled={!index} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
      <span>{index + 1} / {urls.length}</span>
      <button aria-label="下一张" disabled={index + 1 === urls.length} onClick={() => move(1)}><ChevronRight size={18} /></button>
      <button aria-label="缩小" disabled={scale <= 1} onClick={() => zoom(scale - .5)}><ZoomOut size={17} /></button>
      <button aria-label="放大" disabled={scale >= 3} onClick={() => zoom(scale + .5)}><ZoomIn size={17} /></button>
      <a aria-label="下载原图" download={"图片-" + (index + 1)} href={urls[index]}><Download size={17} /></a>
      <button aria-label="关闭大图" onClick={close}><X size={18} /></button>
    </footer>
  </dialog>;
}

type Attachment = { file: File; kind: "image" | "file"; key: string; url?: string };

// File selection only prepares a preview. Do not combine a separate upload with
// the text draft, or retry an unconfirmed send under a new request ID.
export function AttachmentPicker({ id, title, fingerprint, busy, setBusy, onSent }: {
  id: string; title: string; fingerprint: string; busy: boolean;
  setBusy: (busy: boolean) => void; onSent: () => void;
}) {
  const [pending, stage] = useState<Attachment>();
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pending) dialog.current?.showModal();
    return () => { if (pending?.url) URL.revokeObjectURL(pending.url); };
  }, [pending]);
  const pick = (file: File, kind: Attachment["kind"]) => {
    const limit = kind === "image" ? 10 : 30;
    const invalid = kind === "image" && !/^image\/(jpeg|png|gif|webp|bmp)$/.test(file.type);
    setError(!file.size || file.size > limit * 1024 * 1024 ? "请选择非空且不超过 " + limit + " MB 的文件"
      : invalid ? "暂不支持此图片格式，可按文件发送" : "");
    stage({ file, kind, key: newOpKey(), url: kind === "image" && !invalid ? URL.createObjectURL(file) : undefined });
  };
  const send = async () => {
    if (busy || !pending || error) return;
    setBusy(true);
    try {
      await api.sendAttachment(id, pending.file, pending.kind, fingerprint, pending.key);
      stage(undefined);
      onSent();
    } catch (e) {
      setError((e as Error).message || "发送结果未知，请核对");
    } finally { setBusy(false); }
  };
  return <>
    {(["image", "file"] as const).map(kind => {
      const photo = kind === "image";
      const label = photo ? "发送图片" : "发送文件";
      return <label key={kind} className="icon-btn chat-attach" title={label}>
        {photo ? <ImageIcon size={17} /> : <Paperclip size={17} />}
        <input type="file" disabled={busy} aria-label={label} accept={photo ? "image/png,image/jpeg,image/gif,image/webp,image/bmp" : undefined}
          onChange={e => { const file = e.target.files?.[0]; if (file) pick(file, kind); e.target.value = ""; }} />
      </label>;
    })}
    {pending && <dialog ref={dialog} className="attach-dialog" aria-label="确认发送附件"
      onCancel={e => { if (busy) e.preventDefault(); }} onClose={() => stage(undefined)}>
      <strong>发送给 {title}</strong>
      {pending.url && !error ? <img src={pending.url} alt="图片预览" /> : <FileText size={32} />}
      <p>{pending.file.name} · {Math.ceil(pending.file.size / 1024)} KB</p>
      {error && <p role="alert" className="composer-err">{error}</p>}
      <footer><button className="btn btn-ghost" disabled={busy} onClick={() => stage(undefined)}>取消</button>
        <button className="btn btn-primary" disabled={busy || !!error} onClick={send}>{busy ? "发送中…" : "发送附件"}</button>
      </footer>
    </dialog>}
  </>;
}
