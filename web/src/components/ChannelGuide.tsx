import { Power, Plus, QrCode, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, isMock, type Connection, type LoginPrompt } from "../api";
import { PlatformMark, STATE_LABEL } from "../platform";
import { createRequestGate, createSettingsTaskStore, diffSettings } from "../packages/settings-guard";
import { ConfirmGuard } from "../packages/settings-guard/ConfirmGuard";
import { FeishuSettings } from "./FeishuContent";
import { ChannelCatalog, ConfiguredSource } from "./ChannelCatalog";
import type { Source } from "../types";

const connectionStore = createSettingsTaskStore<Connection[]>();
const connectionReadGate = createRequestGate();

type PluginGuardHandle = {
  dirtyCount: number;
  save: () => Promise<boolean>;
};

type GuideProps = {
  sources: Source[];
  refresh: () => void;
  loginID?: string;
  showLogin: (id: string) => void;
};

export function ChannelGuide({ initiallyOpen, sources, refresh, loginID, showLogin }: GuideProps & { initiallyOpen?: boolean }) {
  const [opened, setOpened] = useState(!!initiallyOpen);
  useEffect(() => { if (initiallyOpen) setOpened(true); }, [initiallyOpen]);
  const trigger = useRef<HTMLButtonElement>(null);
  function dismiss() {
    setOpened(false);
    if (initiallyOpen && location.hash.startsWith("#/messages?")) {
      const params = new URLSearchParams(location.hash.split("?")[1]);
      params.delete("channels");
      history.replaceState(history.state, "", "#/messages" + (params.size ? "?" + params : ""));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
    requestAnimationFrame(() => { if (!document.querySelector("dialog[open]")) trigger.current?.focus(); });
  }
  const feishu = sources.find((s) => s.platform === "feishu" && s.can_login);
  return <>
    {feishu && !loginID && <button type="button" className="btn btn-primary inbox-login" onClick={() => showLogin(feishu.id)}>
      <QrCode size={15} />飞书扫码登录
    </button>}
    <button ref={trigger} type="button" className="btn btn-ghost channel-guide-button" onClick={() => setOpened(true)} aria-label="接入渠道" aria-haspopup="dialog" title="管理渠道与插件"><Plus size={15} />接入渠道</button>
    {opened && <Connections sources={sources} refresh={refresh} loginID={loginID}
      showLogin={showLogin} close={dismiss} />}
  </>;
}

function Connections({ sources, refresh, close, loginID, showLogin }: GuideProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const snap = useSyncExternalStore(connectionStore.subscribe, connectionStore.snapshot);
  const [rows, setRows] = useState<Connection[] | undefined>(() => (isMock() ? [] : snap.data));
  const pluginGuards = useRef(new Map<string, PluginGuardHandle>());
  const [dirtyMap, setDirtyMap] = useState<Record<string, number>>({});
  const [pendingGuard, setPendingGuard] = useState<null | { kind: "close" } | { kind: "start"; id: string; name: string; count: number; returnTo: HTMLElement | null }>(null);
  const [guardBusy, setGuardBusy] = useState(false);

  const busyAction = snap.inFlightAction;
  const busyId = busyAction ? busyAction.slice(0, busyAction.lastIndexOf(":")) : "";

  const load = useCallback(async () => {
    const ticket = connectionReadGate.beginRead();
    try {
      const data = isMock() ? [] : await api.connections();
      if (!connectionReadGate.isLatestRead(ticket)) return;
      connectionStore.setData(data);
      if (mounted.current) setRows(data);
    } catch (e) {
      if (connectionReadGate.isLatestRead(ticket)) {
        connectionStore.setReadError((e as Error).message || "无法读取连接状态");
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const el = dialog.current!;
    el.showModal();
    connectionStore.clearWriteError();
    void load();
    const timer = setInterval(() => { void load(); }, 3000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      connectionReadGate.invalidateReads();
      if (el.open) el.close();
    };
  }, [load]);

  const registerPluginGuard = useCallback((id: string, handle: PluginGuardHandle | null) => {
    if (handle) {
      pluginGuards.current.set(id, handle);
      setDirtyMap(prev => (prev[id] === handle.dirtyCount ? prev : { ...prev, [id]: handle.dirtyCount }));
    } else {
      pluginGuards.current.delete(id);
      setDirtyMap(prev => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  }, []);

  const totalDirty = Object.values(dirtyMap).reduce((sum, n) => sum + n, 0);

  const act = async (id: string, action: string) => {
    const isFeishu = rows?.some((c) => c.id === id && c.platform === "feishu") ?? false;
    connectionReadGate.invalidateReads();
    const result = await connectionStore.runWrite(`${id}:${action}`, undefined, async () => {
      await api.connectionAction(id, action);
      const next = isMock() ? [] : await api.connections();
      if (mounted.current) setRows(next);
      refresh();
      return next;
    });
    if (result.ok && mounted.current && action === "start" && isFeishu) {
      close();
      showLogin(id);
    }
  };

  const requestClose = () => {
    if (totalDirty > 0) {
      setPendingGuard({ kind: "close" });
      return;
    }
    close();
  };

  // /connections only contains managed plugins. Built-ins are reported by
  // /sources, along with disconnected archives that must stay history-only.
  const builtins = sources.filter((s) => s.state !== "disabled" && !s.id.startsWith("extension:"));
  const configured = [...(rows ?? []), ...builtins];
  return <dialog
    className="modal handoff connection-dialog"
    ref={dialog}
    aria-label="接入渠道"
    aria-busy={!!busyAction || undefined}
    onKeyDown={e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") e.stopPropagation();
    }}
    onCancel={e => {
      e.preventDefault();
      if (!pendingGuard) requestClose();
    }}
  >
    <div className="handoff-head">接入渠道<button ref={closeBtnRef} type="button" className="handoff-x" aria-label="关闭" onClick={requestClose}><X size={16} /></button></div>
    <div className="handoff-body channel-guide">
      {snap.readError && <div className="sg-banner sg-banner-alert" role="alert">
        <span>读取渠道状态失败 · {snap.readError}</span>
        <div className="sg-banner-actions">
          <button type="button" onClick={() => void load()}>重试</button>
        </div>
      </div>}
      {snap.writeError && <p role="alert" className="notice">渠道操作失败 · {snap.writeError}</p>}
      {busyAction && <p className="handoff-hint" role="status">正在执行渠道操作…可先关闭窗口，操作会在当前标签页继续。</p>}
      {!rows && !snap.readError && <p className="handoff-hint">正在读取连接状态…</p>}
      {configured.length > 0 && <h3>已配置渠道 <span>{configured.length}</span></h3>}
      {rows?.map((c) => (
        <section className="connection-card" key={c.id}>
          <div className="channel-guide-status">
            <PlatformMark platform={c.platform} size={22} />
            <strong>{c.name}</strong>
            <span className="task-pill">{!c.enabled ? "已停用" : c.login === "available" ? "待登录" : STATE_LABEL[c.state]}</span>
          </div>
          <p className="connection-meta">Persona 插件 · v{c.version}
            {c.account && <span> · {c.account}</span>}
            {c.last_sync_at && <span> · 上次同步 {new Date(c.last_sync_at).toLocaleString()}</span>}
          </p>
          {c.enabled && <>
            {c.login === "available" && <p className="handoff-hint">{c.platform === "feishu" ? c.error || "请使用手机飞书扫码登录。" : "请先登录以接收新消息。"}</p>}
            {c.state === "ok" && c.login !== "available" && <p className="handoff-hint">{c.can_send ? "正在接收消息。打开会话后自动检查权限，通过后可以本人身份发送文字。" : "正在接收消息。此连接当前未启用发送。"}停用后不再接收新消息，本地记录会保留。{c.platform === "feishu" && c.login === "signed_in" && "重启后会自动恢复有效登录。"}</p>}
            {c.error && c.state === "error" && c.login !== "available" && <p className="notice">{c.error}</p>}
          </>}
          {!c.enabled && <p className="handoff-hint">{c.platform === "feishu" ? "飞书已停用，无法扫码或接收新消息。点击「启用飞书」后可重新连接。" : "已停止接收新消息。"}本地历史记录仍可查看，重启服务不会自动启用。</p>}
          {c.platform === "feishu" && <FeishuSettings inline />}
          {!c.enabled && c.settings && <PluginSettings row={c} reload={load} onRegister={registerPluginGuard} />}
          {c.enabled && c.login && (c.platform === "feishu" && c.login === "available"
            ? <button type="button" className="btn btn-primary" onClick={() => {
                close();
                if (loginID !== c.id) showLogin(c.id);
              }}><QrCode size={15} />{loginID === c.id ? "返回消息页扫码" : "扫码登录"}</button>
            : <DeviceLogin key={c.login} row={c} reload={async () => { await load(); refresh(); }} />)}
          <div className="connection-actions">
            <button
              type="button"
              className={c.enabled ? "btn btn-ghost" : "btn btn-primary"}
              aria-disabled={!!busyAction || undefined}
              onClick={e => {
                if (busyAction) return;
                if (!c.enabled) {
                  const guard = pluginGuards.current.get(c.id);
                  if (guard && guard.dirtyCount > 0) {
                    setPendingGuard({ kind: "start", id: c.id, name: c.name, count: guard.dirtyCount, returnTo: e.currentTarget });
                    return;
                  }
                }
                void act(c.id, c.enabled ? "pause" : "start");
              }}
            >
              <Power size={14} />{c.enabled ? "停用" : "启用"}{c.platform === "feishu" ? "飞书" : "此渠道"}
            </button>
            {c.enabled && c.login !== "available" && <button
              type="button"
              className="btn btn-primary"
              aria-disabled={!!busyAction || c.state === "syncing" || c.state === "connecting" || undefined}
              onClick={() => {
                if (busyAction || c.state === "syncing" || c.state === "connecting") return;
                void act(c.id, "refresh");
              }}
            >
              <RefreshCw size={14} />{c.state === "syncing" ? "同步中" : "重新连接"}
            </button>}
            {busyId === c.id && <span role="status">处理中…</span>}
          </div>
        </section>
      ))}
      {builtins.map((s) => <ConfiguredSource key={s.id} source={s} />)}
      {rows && configured.length === 0 && <p className="handoff-hint">还没有配置消息渠道。展开下方渠道查看接入步骤。</p>}
      {rows && <ChannelCatalog configured={configured} />}
    </div>
    {pendingGuard && <ConfirmGuard
      title={pendingGuard.kind === "start" ? `「${pendingGuard.name}」有未保存的插件设置` : "放弃未保存的插件设置？"}
      body={pendingGuard.kind === "start"
        ? `当前有 ${pendingGuard.count} 项插件设置尚未保存。启用后插件配置将被收起并按旧配置运行，请选择先保存还是放弃更改。`
        : `当前有 ${totalDirty} 项插件设置尚未保存，直接关闭窗口会丢弃这些更改。`}
      cancelLabel="返回修改"
      busy={guardBusy}
      returnFocusTo={pendingGuard.kind === "start" ? pendingGuard.returnTo : closeBtnRef.current}
      onCancel={() => { if (!guardBusy) setPendingGuard(null); }}
      actions={pendingGuard.kind === "start" ? [
        {
          label: guardBusy ? "保存中…" : "保存并启用",
          tone: "primary",
          busy: guardBusy,
          onSelect: async () => {
            const handle = pluginGuards.current.get(pendingGuard.id);
            if (!handle) { setPendingGuard(null); return; }
            setGuardBusy(true);
            const ok = await handle.save();
            setGuardBusy(false);
            if (ok) {
              const targetId = pendingGuard.id;
              setPendingGuard(null);
              void act(targetId, "start");
            } else {
              setPendingGuard(null);
            }
          },
        },
        {
          label: "放弃更改并启用",
          tone: "danger",
          busy: guardBusy,
          onSelect: () => {
            const targetId = pendingGuard.id;
            setPendingGuard(null);
            void act(targetId, "start");
          },
        },
      ] : [
        {
          label: "放弃更改并关闭",
          tone: "danger",
          onSelect: () => {
            setPendingGuard(null);
            close();
          },
        },
      ]}
    />}
  </dialog>;
}

export function FeishuLogin({ source, refresh, showHistory }: {
  source: Source; refresh: () => void; showHistory?: () => void;
}) {
  return <section className="feishu-login" aria-label="飞书扫码登录">
    <div className="feishu-login-content">
      <h2><PlatformMark platform="feishu" size={26} />登录飞书</h2>
      {source.error && <p className="handoff-hint">{source.error}</p>}
      <DeviceLogin row={source} inline reload={refresh} />
      {showHistory && <button className="btn btn-ghost" onClick={showHistory}>查看本地历史消息</button>}
    </div>
  </section>;
}

function DeviceLogin({ row, reload, inline = false }: {
  row: Pick<Connection, "id" | "name" | "login" | "platform">; reload: () => void | Promise<void>; inline?: boolean;
}) {
  const [prompt, setPrompt] = useState<LoginPrompt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [finishing, setFinishing] = useState(false);
  const generation = useRef(0);
  const pending = useRef<string>();
  const active = row.login === "signed_in";
  const cancel = () => {
    ++generation.current;
    const flow = pending.current;
    pending.current = undefined;
    if (flow) void api.connectionAction(row.id, "cancel", flow).catch(() => {});
  };
  useEffect(() => cancel, [row.id]);
  useEffect(() => {
    if (!finishing) return;
    const timer = setTimeout(() => setFinishing(false), 10000);
    return () => clearTimeout(timer);
  }, [finishing]);
  const stop = () => {
    cancel();
    setPrompt(undefined); setBusy(""); setError("");
  };
  const act = async (action: "login" | "poll" | "logout") => {
    const ticket = ++generation.current;
    setBusy(action); setError("");
    if (action === "login") setPrompt(undefined);
    try {
      const result = await api.connectionAction(row.id, action, pending.current);
      if (ticket !== generation.current) {
        if (result?.flow) void api.connectionAction(row.id, "cancel", result.flow).catch(() => {});
        return;
      }
      pending.current = result?.flow;
      setPrompt(result?.done ? undefined : result);
      if (result?.done) { setFinishing(true); await reload(); }
    } catch (e) {
      if (ticket === generation.current) {
        setPrompt(undefined); setError((e as Error).message);
      }
    } finally {
      if (ticket === generation.current) setBusy("");
    }
  };
  // Start once per visit. Source/status refreshes must not rotate the code.
  useEffect(() => {
    if (!inline || active) return;
    const timer = setTimeout(() => void act("login"), 0);
    return () => clearTimeout(timer);
  }, [row.id, inline, active]);
  useEffect(() => {
    if (!inline || !finishing) return;
    const timer = setInterval(reload, 1500);
    return () => clearInterval(timer);
  }, [inline, finishing]);
  useEffect(() => {
    if (!prompt || active) return;
    const timer = setTimeout(() => act("poll"), (prompt.interval || 5) * 1000 + 200);
    return () => clearTimeout(timer);
  }, [prompt, active]);
  useEffect(() => {
    if (!prompt?.expires_at || active) return;
    const timer = setTimeout(() => {
      stop();
      setError("二维码已过期，请重新获取");
    }, Math.max(0, prompt.expires_at - Date.now()));
    return () => clearTimeout(timer);
  }, [prompt?.expires_at, active]);

  return <>
    {error && <p className="notice" role="alert">{error}</p>}
    {finishing ? <p role="status">{active ? "正在退出…" : "已确认，正在同步账号…"}</p> : active ? <button className="btn btn-ghost" disabled={!!busy} onClick={() => {
      if (confirm(`退出「${row.name}」后需要重新登录，本地历史记录会保留。确认退出？`)) act("logout");
    }}>退出{row.platform === "feishu" ? "飞书" : "当前"}账号</button> : prompt || busy === "login" ? <div className="connection-qr">
      {prompt?.png ? <>
        {inline && <p>请用手机飞书「扫一扫」扫描下方二维码</p>}
        <img src={"data:image/png;base64," + prompt.png} alt={row.name + "登录二维码"} width={inline ? 280 : 200} height={inline ? 280 : 200} />
        <strong role="status">{prompt.issuer} · 等待手机确认</strong>
        <p className="handoff-hint">{inline && !prompt.url ? "确认后会在本机加密保存登录信息，重启后自动恢复。退出飞书账号会清除登录信息。" : "请使用手机扫码，核对授权信息后确认登录。"}</p>
        {prompt.url && <a target="_blank" rel="noreferrer" href={prompt.url}>打开 {new URL(prompt.url).hostname} 授权页</a>}
        {prompt.user_code && <strong>{prompt.user_code}</strong>}
      </> : <p className="qr-wait" role="status">正在获取登录二维码…</p>}
      <div className="connection-actions">
        {prompt && <button className="btn btn-ghost" disabled={!!busy} onClick={() => act("login")}><RefreshCw size={14} />刷新二维码</button>}
        <button className="btn btn-ghost" onClick={stop}>取消登录</button>
      </div>
    </div> : <button className="btn btn-primary" disabled={!!busy} onClick={() => act("login")}><QrCode size={15} />扫码登录</button>}
  </>;
}

function PluginSettings({ row, reload, onRegister }: {
  row: Connection;
  reload: () => Promise<void>;
  onRegister: (id: string, handle: PluginGuardHandle | null) => void;
}) {
  const [pending, setPending] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const fields = row.settings ?? [];
  const base = Object.fromEntries(fields.map((f) => [f.name, f.value]));
  const { count } = diffSettings(base, pending);

  const save = useCallback(async () => {
    if (savingRef.current) return false;
    const latestBase = Object.fromEntries((row.settings ?? []).map((f) => [f.name, f.value]));
    const latestDiff = diffSettings(latestBase, pending);
    if (!latestDiff.count) return true;
    savingRef.current = true;
    setSaving(true);
    setMessage("");
    setIsError(false);
    try {
      await api.saveExtensionSettings(row.id, Object.fromEntries((row.settings ?? []).map((f) => [f.name, pending[f.name] ?? f.value])));
      await reload();
      setPending({});
      setMessage("已保存，启用后生效");
      return true;
    } catch (e) {
      setIsError(true);
      setMessage((e as Error).message || "保存插件设置失败");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [pending, reload, row.id, row.settings]);

  useEffect(() => {
    onRegister(row.id, { dirtyCount: count, save });
  }, [count, onRegister, row.id, save]);

  useEffect(() => () => onRegister(row.id, null), [onRegister, row.id]);

  return <form className="connection-options" onSubmit={async (e) => {
    e.preventDefault();
    if (!savingRef.current && count > 0) void save();
  }}>
    {fields.map((f) => <label key={f.name} className="template-field">{f.title}
      <select aria-disabled={saving || undefined} value={pending[f.name] ?? f.value} onChange={(e) => {
        if (savingRef.current) return;
        setMessage("");
        setIsError(false);
        setPending({ ...pending, [f.name]: e.target.value });
      }}>
        {f.options.map((v) => <option key={v} value={v}>{v === "true" ? "开启" : v === "false" ? "关闭" : v}</option>)}
      </select>
    </label>)}
    <button type="submit" className="btn btn-ghost" aria-disabled={saving || count === 0 || undefined}>
      {saving ? "保存中…" : count > 0 ? `保存设置（${count}）` : "保存设置"}
    </button>
    {message && <span role={isError ? "alert" : "status"} className={isError ? "notice" : "handoff-hint"}>{message}</span>}
  </form>;
}
