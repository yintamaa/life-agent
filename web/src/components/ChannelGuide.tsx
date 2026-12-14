import { Pause, Play, Plus, QrCode, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, isMock, type Connection, type LoginPrompt } from "../api";
import { PlatformMark, STATE_LABEL } from "../platform";
import type { Source } from "../types";

export function ChannelGuide({ sources, refresh }: { sources: Source[]; refresh: () => void }) {
  const [opened, setOpened] = useState(false);
  const [loginID, setLoginID] = useState<string>();
  const feishu = sources.find((s) => s.platform === "feishu" && s.can_login);
  return <>
    {feishu && <button className="btn btn-primary inbox-login" onClick={() => { setLoginID(feishu.id); setOpened(true); }}>
      <QrCode size={15} />飞书扫码登录
    </button>}
    <button className="btn btn-ghost channel-guide-button" onClick={() => setOpened(true)} aria-label="接入渠道" title="管理渠道与插件"><Plus size={15} />接入渠道</button>
    {opened && <Connections sources={sources} refresh={refresh} loginID={loginID}
      clearLogin={() => setLoginID(undefined)} close={() => { setLoginID(undefined); setOpened(false); }} />}
  </>;
}

function Connections({ sources, refresh, close, loginID, clearLogin }: {
  sources: Source[]; refresh: () => void; close: () => void; loginID?: string; clearLogin: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Connection[]>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const seq = useRef(0);

  const load = async () => {
    const ticket = ++seq.current;
    try {
      const data = isMock() ? [] : await api.connections();
      if (ticket !== seq.current) return;
      setRows(data);
    } catch (e) { if (ticket === seq.current) setError((e as Error).message); }
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    void load();
    const timer = setInterval(load, 3000);
    return () => { clearInterval(timer); ++seq.current; el.close(); };
  }, []);
  const act = async (id: string, action: string) => {
    if (busy) return;
    setBusy(id); setError(""); ++seq.current;
    try {
      await api.connectionAction(id, action);
      await load();
      refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };
  const fallback = sources.find((s) => s.platform === "feishu" && !s.id.startsWith("extension:") && s.state !== "disabled");
  return <dialog className="modal handoff connection-dialog" ref={dialog} aria-label="渠道与插件" onCancel={close}>
    <div className="handoff-head">渠道与插件<button className="handoff-x" aria-label="关闭" onClick={close}><X size={16} /></button></div>
    <div className="handoff-body channel-guide">
      {error && <p role="alert" className="notice">{error}</p>}
      {!rows && !error && <p className="handoff-hint">正在读取连接状态…</p>}
      {rows?.map((c) => (
        <section className="connection-card" key={c.id}>
          <div className="channel-guide-status">
            <PlatformMark platform={c.platform} size={22} />
            <strong>{c.name}</strong>
            <span className="task-pill">{!c.enabled ? "已暂停" : c.login === "available" ? "待登录" : STATE_LABEL[c.state]}</span>
          </div>
          <p className="connection-meta">Persona 插件 · v{c.version}
            {c.account && <span> · {c.account}</span>}
            {c.last_sync_at && <span> · 上次同步 {new Date(c.last_sync_at).toLocaleString()}</span>}
          </p>
          {c.enabled && <>
            {c.state === "ok" && <p className="handoff-hint">{c.can_send ? "已授权的会话可确认发送文字" : "只读同步"} · 可在会话「消息规则」里开启本人指令。</p>}
            {c.error && c.state === "error" && c.login !== "available" && <p className="notice">{c.error}</p>}
          </>}
          {!c.enabled && <p className="handoff-hint">启用后会在本机运行这个已登记的插件。</p>}
          {!c.enabled && c.settings && <PluginSettings row={c} reload={load} />}
          {c.enabled && c.login && <DeviceLogin key={c.login} row={c} start={loginID === c.id} onStart={clearLogin} reload={async () => { await load(); refresh(); }} />}
          <div className="connection-actions">
            <button className="btn btn-ghost" disabled={!!busy} onClick={() => act(c.id, c.enabled ? "pause" : "start")}>
              {c.enabled ? <><Pause size={14} />暂停同步</> : <><Play size={14} />启用同步</>}
            </button>
            {c.enabled && c.login !== "available" && <button className="btn btn-primary" disabled={!!busy || c.state === "syncing" || c.state === "connecting"} onClick={() => act(c.id, "refresh")}>
              <RefreshCw size={14} />{c.state === "syncing" ? "同步中" : "立即同步"}
            </button>}
            {busy === c.id && <span role="status">处理中…</span>}
          </div>
        </section>
      ))}
      {rows && fallback && !rows.some((c) => c.platform === "feishu") && <section className="connection-card">
        <div className="channel-guide-status"><PlatformMark platform="feishu" size={20} /><strong>飞书消息同步</strong>
          <span className="task-pill">{STATE_LABEL[fallback.state]}</span></div>
        {fallback?.send_blocked && <p className="handoff-hint">{fallback.send_blocked}</p>}
      </section>}
      {rows?.length === 0 && <p className="handoff-hint">尚未登记本地插件。可在 config.yaml 的 extensions 中登记已审核的 Persona 连接器。</p>}
    </div>
  </dialog>;
}

function DeviceLogin({ row, reload, start, onStart }: {
  row: Connection; reload: () => Promise<void>; start: boolean; onStart: () => void;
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
  // Only a click on the inbox shortcut starts login. Opening channel
  // settings or receiving a status update must never create a new QR.
  useEffect(() => {
    if (!start) return;
    const timer = setTimeout(() => {
      onStart();
      if (!active) void act("login");
    }, 0);
    return () => clearTimeout(timer);
  }, [start, active]);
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
      if (confirm("确认退出当前插件账号？历史消息会保留。")) act("logout");
    }}>退出插件账号</button> : prompt || busy === "login" ? <div className="connection-qr">
      {prompt?.png ? <>
        <img src={"data:image/png;base64," + prompt.png} alt={row.name + "登录二维码"} width={200} height={200} />
        <strong role="status">{prompt.issuer} · 等待确认</strong>
        <p className="handoff-hint">{row.platform === "feishu" && !prompt.url ? "仅在获准的账号上使用飞书扫码。确认后将建立新的网页版会话。" : "请使用手机扫码，核对授权信息后确认登录。"}</p>
        {prompt.url && <a target="_blank" rel="noreferrer" href={prompt.url}>打开 {new URL(prompt.url).hostname} 授权页</a>}
        {prompt.user_code && <strong>{prompt.user_code}</strong>}
      </> : <p role="status">正在获取登录二维码…</p>}
      <div className="connection-actions">
        {prompt && <button className="btn btn-ghost" disabled={!!busy} onClick={() => act("login")}><RefreshCw size={14} />刷新二维码</button>}
        <button className="btn btn-ghost" onClick={stop}>取消登录</button>
      </div>
    </div> : <button className="btn btn-primary" disabled={!!busy} onClick={() => act("login")}><QrCode size={15} />扫码登录</button>}
  </>;
}

function PluginSettings({ row, reload }: { row: Connection; reload: () => Promise<void> }) {
  const [pending, setPending] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const fields = row.settings ?? [];
  return <form className="connection-options" onSubmit={async (e) => {
    e.preventDefault(); setSaving(true);
    try {
      await api.saveExtensionSettings(row.id, Object.fromEntries(fields.map((f) => [f.name, pending[f.name] ?? f.value])));
      await reload(); setPending({}); setMessage("已保存，启用后生效");
    } catch (e) { setMessage((e as Error).message); }
    finally { setSaving(false); }
  }}>
    {fields.map((f) => <label key={f.name} className="template-field">{f.title}
      <select disabled={saving} value={pending[f.name] ?? f.value} onChange={(e) => {
        setMessage(""); setPending({ ...pending, [f.name]: e.target.value });
      }}>
        {f.options.map((v) => <option key={v} value={v}>{v === "true" ? "开启" : v === "false" ? "关闭" : v}</option>)}
      </select>
    </label>)}
    <button className="btn btn-ghost" disabled={saving || !Object.keys(pending).length}>保存设置</button>
    {message && <span role="status" className="handoff-hint">{message}</span>}
  </form>;
}
