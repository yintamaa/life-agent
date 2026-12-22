import { ChevronLeft, ChevronRight, Download, FileText, Image as ImageIcon, Paperclip, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, newOpKey } from "../api";
import {
  createAttachmentStore,
  evaluateAttachmentSend,
  type AttachmentKind,
} from "../packages/composer/confirmedSend";
import "../packages/composer/confirmed-send.css";

const attachmentStore = createAttachmentStore<File>();

function withRetryParam(url: string, attempt: number) {
  if (!attempt || /^(?:data|blob):/i.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`;
}

export function Gallery({ urls, start, close }: { urls: string[]; start: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [index, select] = useState(start);
  const [scale, zoom] = useState(1);
  const [failed, fail] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const dismiss = () => {
    const target = opener.current;
    if (dialog.current?.open) dialog.current.close();
    close();
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus({ preventScroll: true });
    });
  };

  const move = (delta: number) => {
    if (index + delta < 0 || index + delta >= urls.length) return;
    select(index + delta);
    zoom(1);
    fail(false);
    setAttempt(0);
  };

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    closeBtn.current?.focus({ preventScroll: true });
  }, []);

  const src = withRetryParam(urls[index] ?? "", attempt);

  return <dialog ref={dialog} className="chat-gallery" aria-label="查看大图"
    onCancel={(e) => { e.preventDefault(); dismiss(); }}
    onKeyDown={(e) => {
      if (e.key === "ArrowLeft") { e.preventDefault(); move(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); move(1); }
      else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoom((s) => Math.min(3, s + 0.5)); }
      else if (e.key === "-") { e.preventDefault(); zoom((s) => Math.max(1, s - 0.5)); }
      else if (e.key === "0") { e.preventDefault(); zoom(1); }
    }}>
    <div className="gallery-stage" key={`${index}-${attempt}`} onClick={(e) => { if (e.target === e.currentTarget) dismiss(); }}>
      {failed ? (
        <div className="gallery-error" role="alert">
          <p>图片加载失败</p>
          <button type="button" className="btn btn-primary" onClick={() => { fail(false); setAttempt((n) => n + 1); }}>
            <RotateCcw size={15} /> 重试加载
          </button>
        </div>
      ) : (
        <img src={src} alt="消息大图" onError={() => fail(true)}
          style={{ maxWidth: scale * 92 + "vw", maxHeight: scale * 82 + "dvh", width: scale > 1 ? scale * 92 + "vw" : "auto" }}
          onDoubleClick={() => zoom(scale === 1 ? 2 : 1)} />
      )}
    </div>
    <footer>
      <button type="button" aria-label="上一张" disabled={!index} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
      <span>{index + 1} / {urls.length}</span>
      <button type="button" aria-label="下一张" disabled={index + 1 === urls.length} onClick={() => move(1)}><ChevronRight size={18} /></button>
      <button type="button" aria-label="缩小" disabled={scale <= 1} onClick={() => zoom((s) => Math.max(1, s - 0.5))}><ZoomOut size={17} /></button>
      <button type="button" className="gallery-zoom" aria-label="重置缩放" title="重置缩放（0）" disabled={scale === 1} onClick={() => zoom(1)}>
        {Math.round(scale * 100)}%
      </button>
      <button type="button" aria-label="放大" disabled={scale >= 3} onClick={() => zoom((s) => Math.min(3, s + 0.5))}><ZoomIn size={17} /></button>
      <a aria-label="下载原图" download={"图片-" + (index + 1)} href={urls[index]}><Download size={17} /></a>
      <button ref={closeBtn} type="button" aria-label="关闭大图" onClick={dismiss}><X size={18} /></button>
    </footer>
  </dialog>;
}

// File selection only prepares a preview. Keep staged file, in-flight lock,
// and idempotency key in tab memory keyed by conversation ID so switching
// threads or fingerprint refreshes never cause blind double-sends.
export function AttachmentPicker({ id, title, fingerprint, busy, setBusy, onSent }: {
  id: string; title: string; fingerprint: string; busy: boolean;
  setBusy: (busy: boolean) => void; onSent: () => void;
}) {
  const store = useMemo(() => attachmentStore(`attachment:${id}`), [id]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const recoveryBtn = useRef<HTMLButtonElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string>();

  const staged = state.staged;
  const sending = state.status === "sending";
  const pickerBlocked = busy || sending || state.status === "uncertain";
  const guard = evaluateAttachmentSend(state, fingerprint);

  useEffect(() => {
    setBusy(sending);
    return () => { setBusy(false); };
  }, [sending, setBusy]);

  useEffect(() => {
    if (!staged || staged.kind !== "image" || staged.validationError) {
      setPreviewUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(staged.file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [staged?.file, staged?.kind, staged?.validationError]);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (state.modalOpen && staged) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [state.modalOpen, staged]);

  const restoreFocus = (toRecovery = false) => {
    requestAnimationFrame(() => {
      const target = toRecovery ? recoveryBtn.current : opener.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
      else if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      else imageInput.current?.focus({ preventScroll: true });
    });
  };

  const pick = (file: File, kind: AttachmentKind, trigger: HTMLElement | null) => {
    if (pickerBlocked) return;
    opener.current = trigger;
    const limit = kind === "image" ? 10 : 30;
    const invalid = kind === "image" && !/^image\/(jpeg|png|gif|webp|bmp)$/.test(file.type);
    const validationError = !file.size || file.size > limit * 1024 * 1024
      ? `请选择非空且不超过 ${limit} MB 的文件`
      : invalid ? "暂不支持此图片格式，可按文件发送" : undefined;
    store.stage({
      file,
      name: file.name,
      size: file.size,
      kind,
      key: newOpKey(),
      fingerprint,
      validationError,
    });
  };

  const send = async () => {
    if (busy) return;
    const ticket = store.begin(fingerprint);
    if (!ticket) return;
    try {
      await api.sendAttachment(id, ticket.file, ticket.kind, ticket.fingerprint, ticket.key);
      ticket.finish();
      onSent();
      restoreFocus();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : undefined;
      const message = e instanceof Error && e.message ? e.message : "发送结果未确认，请先核对聊天记录";
      ticket.finish({ error: message, status });
    }
  };

  const collapseModal = () => {
    if (!store.closeModal()) return;
    const next = store.snapshot();
    restoreFocus(next.status !== "idle");
  };

  const dismissAll = () => {
    if (!store.dismiss()) return;
    restoreFocus();
  };

  const showRecoveryBar = !!staged && !state.modalOpen;
  const actionLabel = sending
    ? "发送中…"
    : state.status === "uncertain"
      ? "原号重试"
      : state.status === "failed"
        ? "重试发送"
        : "发送附件";

  return <>
    {showRecoveryBar && staged && (
      <div className={`attach-recovery is-${state.status}`} role="region" aria-label="待处理的附件">
        <span className="attach-recovery-text" role={state.status === "uncertain" || state.status === "failed" ? "alert" : "status"}>
          {state.status === "sending"
            ? `正在发送附件「${staged.name}」至「${title}」…`
            : state.status === "uncertain"
              ? `附件「${staged.name}」发往「${title}」结果未确认，请先核对聊天记录`
              : state.status === "failed"
                ? `附件「${staged.name}」发往「${title}」失败：${state.error}`
                : `待发送附件「${staged.name}」至「${title}」`}
        </span>
        <div className="attach-recovery-actions">
          <button ref={recoveryBtn} type="button" className="btn btn-ghost btn-sm" onClick={(e) => {
            opener.current = e.currentTarget;
            store.openModal();
          }}>
            {state.status === "uncertain" ? "打开核对" : state.status === "sending" ? "查看进度" : "查看并处理"}
          </button>
          {state.status !== "sending" && (
            <button type="button" className="btn btn-quiet btn-sm" onClick={dismissAll}>
              {state.status === "uncertain" ? "已核对，关闭" : "放弃"}
            </button>
          )}
        </div>
      </div>
    )}
    {(["image", "file"] as const).map((kind) => {
      const photo = kind === "image";
      const label = photo ? "发送图片" : "发送文件";
      return <label key={kind} className="icon-btn chat-attach" title={pickerBlocked ? "当前有待核对或发送中的附件" : label} aria-disabled={pickerBlocked || undefined}>
        {photo ? <ImageIcon size={17} /> : <Paperclip size={17} />}
        <input
          ref={photo ? imageInput : undefined}
          type="file"
          aria-label={label}
          aria-disabled={pickerBlocked || undefined}
          accept={photo ? "image/png,image/jpeg,image/gif,image/webp,image/bmp" : undefined}
          onClick={(e) => { if (pickerBlocked) e.preventDefault(); }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) pick(file, kind, e.currentTarget);
            e.target.value = "";
          }}
        />
      </label>;
    })}
    {staged && state.modalOpen && <dialog ref={dialog} className="attach-dialog" aria-label="确认发送附件"
      onCancel={(e) => {
        e.preventDefault();
        collapseModal();
      }}>
      <strong>发送给 {title}</strong>
      {previewUrl && !staged.validationError ? <img src={previewUrl} alt="图片预览" /> : <FileText size={32} />}
      <p>{staged.name} · {Math.max(1, Math.ceil(staged.size / 1024))} KB</p>
      {staged.validationError && <p role="alert" className="composer-err">{staged.validationError}</p>}
      {state.status === "failed" && state.error && (
        <p role="alert" className="composer-err">
          {state.error}
          {state.errorStatus === 403 ? "（未受理，权限恢复后可沿用原编号重试）" : ""}
        </p>
      )}
      {state.status === "uncertain" && (
        <div className="attach-uncertain" role="alert">
          <div>发送结果未确认，对方可能已收到此附件：{state.error}</div>
          {guard.reason === "fingerprint_changed" ? (
            <p className="reply-confirm-meta">
              发送权限指纹已变化，无法沿用原编号去重。请先核对聊天记录；确认未收到后再关闭并重新选择发送。
            </p>
          ) : (
            <label className="attach-check">
              <input
                type="checkbox"
                checked={state.uncertainUnlocked}
                onChange={(e) => e.target.checked ? store.unlockUncertain(fingerprint) : store.lockUncertain()}
              />
              <span>我已核对聊天记录，确认对方未收到此附件，允许沿用原编号重试</span>
            </label>
          )}
        </div>
      )}
      <footer>
        {state.status === "uncertain" || state.status === "failed" ? (
          <>
            <button type="button" className="btn btn-quiet" aria-disabled={sending || undefined} onClick={collapseModal}>收起去核对</button>
            <button type="button" className="btn btn-ghost" aria-disabled={sending || undefined} onClick={dismissAll}>
              {state.status === "uncertain" ? "已核对，关闭" : "放弃"}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-ghost" aria-disabled={sending || undefined} onClick={collapseModal}>取消</button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          aria-disabled={!guard.canSend || busy || undefined}
          onClick={() => { if (guard.canSend && !busy) void send(); }}
        >
          {actionLabel}
        </button>
      </footer>
    </dialog>}
  </>;
}
