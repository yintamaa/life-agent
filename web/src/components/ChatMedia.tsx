import { tr } from "@life-agent/language/locale";
import { FileText, Image as ImageIcon, Paperclip } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, newOpKey } from "../api";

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
    setError(!file.size || file.size > limit * 1024 * 1024 ? tr("请选择非空且不超过") + " " + limit + " " + tr("MB 的文件")
      : invalid ? tr("暂不支持此图片格式，可按文件发送") : "");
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
      setError((e as Error).message || tr("发送结果未知，请核对"));
    } finally { setBusy(false); }
  };
  return <>
    {(["image", "file"] as const).map(kind => {
      const photo = kind === "image";
      const label = photo ? tr("发送图片") : tr("发送文件");
      return <label key={kind} className="icon-btn chat-attach" title={label}>
        {photo ? <ImageIcon size={17} /> : <Paperclip size={17} />}
        <input type="file" disabled={busy} aria-label={label} accept={photo ? "image/png,image/jpeg,image/gif,image/webp,image/bmp" : undefined}
          onChange={e => { const file = e.target.files?.[0]; if (file) pick(file, kind); e.target.value = ""; }} />
      </label>;
    })}
    {pending && <dialog ref={dialog} className="attach-dialog" aria-label={tr("确认发送附件")}
      onCancel={e => { if (busy) e.preventDefault(); }} onClose={() => stage(undefined)}>
      <strong>{tr("发送给")} {title}</strong>
      {pending.url && !error ? <img src={pending.url} alt={tr("图片预览")} /> : <FileText size={32} />}
      <p>{pending.file.name} · {Math.ceil(pending.file.size / 1024)} KB</p>
      {error && <p role="alert" className="composer-err">{error}</p>}
      <footer><button className="btn btn-ghost" disabled={busy} onClick={() => stage(undefined)}>{tr("取消")}</button>
        <button className="btn btn-primary" disabled={busy || !!error} onClick={send}>{busy ? tr("发送中…") : tr("发送附件")}</button>
      </footer>
    </dialog>}
  </>;
}
