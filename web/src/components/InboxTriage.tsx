import { ListFilter, X } from "lucide-react";
import "./inbox-triage.css";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { isMock, postJSON, req } from "../api";
import { createRequestGate, createSettingsTaskStore } from "../packages/settings-guard";
import { ConfirmGuard } from "../packages/settings-guard/ConfirmGuard";
import type { Conversation } from "../types";

type Catalog = { default?: string; models?: { id: string; name: string }[] };
const admin = { "X-Lifeagent-Admin": "1" };
type Settings = { model: string; enabled: boolean; available: boolean; editable: boolean };
const labels = { action: "需要看", fyi: "知悉", noise: "噪音" };

const triageStore = createSettingsTaskStore<Settings>();
const triageReadGate = createRequestGate();
const catalogReadGate = createRequestGate();

export function TriageHint({ conv }: { conv: Conversation }) {
  if (!conv.tier || conv.is_alert) return null;
  return <div className={`triage-hint ${conv.tier}`}>
    <strong>{labels[conv.tier]}</strong>
    <span>{conv.triage_mode === "ai" ? "AI" : "规则"} · {conv.triage_reason}</span>
  </div>;
}

export function InboxTriage({ onChange }: { onChange?: () => void } = {}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const snap = useSyncExternalStore(triageStore.subscribe, triageStore.snapshot);
  const [loading, setLoading] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [draft, setDraft] = useState<string>();
  const [pendingDiscard, setPendingDiscard] = useState<null | { kind: "close" } | { kind: "select"; model: string }>(null);

  const settings = snap.data;
  const displayed = settings ? { ...settings, ...snap.pendingPatch } : undefined;
  const busy = !!snap.inFlightAction;
  const models = catalog?.models ?? [];
  const selected = displayed?.model || "";
  const savedModel = settings?.model || "";
  const manual = draft !== undefined || (!!selected && !models.some(m => m.id === selected));
  const unsaved = draft !== undefined && draft.trim() !== savedModel;
  const canSaveDraft = !!draft?.trim() && draft.trim() !== savedModel;

  const loadCatalog = useCallback(async () => {
    const ticket = catalogReadGate.beginRead();
    setCatalogLoading(true);
    setCatalogError("");
    try {
      const next = await req<Catalog>("/api/triage/models", { headers: admin });
      if (!catalogReadGate.isLatestRead(ticket)) return;
      setCatalog(next);
    } catch (e) {
      if (!catalogReadGate.isLatestRead(ticket)) return;
      setCatalogError((e as Error).message || "无法读取本机模型列表");
    } finally {
      if (catalogReadGate.isLatestRead(ticket)) setCatalogLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    if (isMock()) return;
    const ticket = triageReadGate.beginRead();
    setLoading(true);
    triageStore.clearReadError();
    try {
      const next = await req<Settings>("/api/triage");
      if (!triageReadGate.isLatestRead(ticket)) return;
      if (!triageStore.snapshot().inFlightAction) {
        triageStore.setData(next);
      }
      if (next.editable && next.available) {
        void loadCatalog();
      }
    } catch (e) {
      if (!triageReadGate.isLatestRead(ticket)) return;
      triageStore.setReadError((e as Error).message || "无法读取分拣设置");
    } finally {
      if (triageReadGate.isLatestRead(ticket)) setLoading(false);
    }
  }, [loadCatalog]);

  const saveChange = async (action: string, change: Partial<Pick<Settings, "enabled" | "model">>) => {
    triageReadGate.invalidateReads();
    const result = await triageStore.runWrite(action, change, () => postJSON<Settings>("/api/triage", change, admin));
    if (result.ok) {
      if (change.model !== undefined) setDraft(undefined);
      onChange?.();
    }
  };

  const finishClose = () => {
    setPendingDiscard(null);
    setDraft(undefined);
    if (dialog.current?.open) dialog.current.close();
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const requestClose = () => {
    if (unsaved) {
      setPendingDiscard({ kind: "close" });
      return;
    }
    finishClose();
  };

  const toggleDisabled = !displayed || !displayed.editable || (!displayed.enabled && (!displayed.available || unsaved));

  return <>
    <button
      ref={trigger}
      type="button"
      className="btn btn-ghost channel-guide-button"
      aria-label="消息分拣"
      title="消息分拣"
      aria-haspopup="dialog"
      onClick={() => {
        triageStore.clearWriteError();
        setPendingDiscard(null);
        dialog.current?.showModal();
        if (!isMock() && !triageStore.snapshot().inFlightAction) void loadSettings();
      }}
    >
      <ListFilter size={15} />{onChange ? "分拣设置" : "分拣"}
    </button>
    <dialog
      className="modal inbox-triage"
      ref={dialog}
      aria-label="消息分拣设置"
      aria-busy={busy || loading || undefined}
      onKeyDown={e => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") e.stopPropagation();
      }}
      onCancel={e => {
        e.preventDefault();
        if (!pendingDiscard) requestClose();
      }}
    >
      <header className="handoff-head">消息分拣<button ref={closeBtnRef} type="button" className="handoff-x" aria-label="关闭分拣设置" onClick={requestClose}><X size={16} /></button></header>
      <div className="handoff-body">
        <div><strong>需要看</strong> · 真人私聊、提到你或来自重要联系人的消息</div>
        <div><strong>知悉</strong> · 群聊动态和普通邮件</div>
        <div><strong>噪音</strong> · 自动通知和规则静音的会话</div>
        <p className="handoff-hint">「今日重点」单独追踪飞书请求和本人承诺。展开标题查看原文，回复会话不会完成事项。稍后提醒会在一小时后回到列表。线上告警单独展示。</p>
        <strong>飞书 AI 分拣</strong>
        <p className="handoff-hint">开启后也会从同一批消息提取待办，关闭后继续使用本地规则。不会自动回复或上报已读。</p>
        <p className="handoff-hint">开启后，本机 Codex 会把 LarkAgentX 待分拣私聊和群聊中近 24 小时的上下文发给模型，判断是否有人在等你处理。每个会话最多 8 条，每条最多 400 字，可能消耗模型额度。分拣使用 Codex 默认登录，不读取个人配置文件。模型不可用时沿用规则。</p>
        {snap.readError && <div className="sg-banner sg-banner-alert" role="alert">
          <span>读取设置失败 · {snap.readError}</span>
          <div className="sg-banner-actions">
            <button type="button" aria-disabled={loading || undefined} onClick={() => { if (!loading) void loadSettings(); }}>
              {loading ? "重试中…" : "重试"}
            </button>
          </div>
        </div>}
        {snap.writeError && <div className="sg-banner sg-banner-alert" role="alert">
          <span>保存设置失败 · {snap.writeError}</span>
        </div>}
        {busy && <p className="handoff-hint" role="status">正在保存分拣设置…可先关闭窗口，保存会在当前标签页继续，重开可查看结果。</p>}
        {isMock() ? <span>示例模式仅展示分类</span> : !displayed && loading ? <span role="status">正在读取设置…</span> : displayed && <>
          <label className={busy || toggleDisabled ? "triage-lock" : undefined}>
            <input
              type="checkbox"
              checked={displayed.enabled}
              aria-disabled={busy || toggleDisabled || undefined}
              onChange={e => {
                if (busy || toggleDisabled) return;
                void saveChange("toggle", { enabled: e.target.checked });
              }}
            /> 启用飞书 AI 分拣
          </label>
          {displayed.editable && displayed.available && <>
            <label className="triage-model">分拣模型
              <select
                ref={selectRef}
                aria-label="分拣模型"
                value={manual ? "@custom" : selected}
                aria-disabled={busy || undefined}
                onChange={e => {
                  if (busy) return;
                  const model = e.target.value;
                  if (model === "@custom") {
                    setDraft(savedModel);
                    return;
                  }
                  if (unsaved) {
                    setPendingDiscard({ kind: "select", model });
                    return;
                  }
                  setDraft(undefined);
                  void saveChange("model", { model });
                }}
              >
                <option value="">Codex 默认{catalog?.default ? " · " + catalog.default : ""}</option>
                {models.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
                <option value="@custom">自定义模型…</option>
              </select>
            </label>
            {manual && <form className="triage-model" onSubmit={e => {
              e.preventDefault();
              if (!busy && canSaveDraft && draft) void saveChange("model", { model: draft.trim() });
            }}>
              <input
                aria-label="分拣模型 ID"
                placeholder="输入模型 ID"
                maxLength={128}
                value={draft ?? savedModel}
                readOnly={busy}
                aria-disabled={busy || undefined}
                onChange={e => { if (!busy) setDraft(e.target.value); }}
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                aria-disabled={busy || !canSaveDraft || undefined}
              >{busy && snap.inFlightAction === "model" ? "保存中…" : "保存模型"}</button>
            </form>}
            {catalogError && <div className="sg-banner sg-banner-warn" role="alert">
              <span>模型目录加载失败 · {catalogError}（仍可手动填写模型 ID）</span>
              <div className="sg-banner-actions">
                <button type="button" aria-disabled={catalogLoading || undefined} onClick={() => { if (!catalogLoading) void loadCatalog(); }}>
                  {catalogLoading ? "加载中…" : "重试加载模型"}
                </button>
              </div>
            </div>}
            <p className="handoff-hint" role="status">
              {catalogLoading ? "正在读取本机模型…" : !catalogError && catalog && !models.length ? "未取得模型目录，可手动填写模型 ID。" : ""}
              {unsaved ? "尚未保存，原设置为 " + (savedModel || "Codex 默认模型") + "。" :
                "设置独立于小刺对话。关闭分拣会保留模型选择。"}
            </p>
          </>}
          {!displayed.editable ? <small>请在运行服务的电脑上修改设置</small>
            : !displayed.available && <small>需要启用本机 Codex 和 LarkAgentX，当前使用规则分拣。</small>}
        </>}
      </div>
      {pendingDiscard && <ConfirmGuard
        title="放弃未保存的自定义模型？"
        body={`你输入的模型 ID「${draft?.trim() || ""}」尚未保存，继续操作会丢失这段修改。`}
        cancelLabel="返回继续编辑"
        returnFocusTo={pendingDiscard.kind === "close" ? closeBtnRef.current : selectRef.current}
        onCancel={() => setPendingDiscard(null)}
        actions={[{
          label: pendingDiscard.kind === "close" ? "放弃并关闭" : "放弃并切换模型",
          tone: "primary",
          onSelect: () => {
            const next = pendingDiscard;
            setPendingDiscard(null);
            setDraft(undefined);
            if (next.kind === "close") finishClose();
            else void saveChange("model", { model: next.model });
          },
        }]}
      />}
    </dialog>
  </>;
}
