import { Pause, Play, Plus, QrCode, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, isMock, type Connection, type LoginPrompt } from "../api";
import { PlatformMark, STATE_LABEL } from "../platform";
import type { Source } from "../types";

export function ChannelGuide({ sources, refresh }: { sources: Source[]; refresh: () => void }) {
  const [opened, setOpened] = useState(false);
  return <>
    <button className="btn btn-ghost channel-guide-button" onClick={() => setOpened(true)} aria-label="接入渠道" title="管理渠道与插件"><Plus size={15} />接入渠道</button>
    {opened && <Connections sources={sources} refresh={refresh} close={() => setOpened(false)} />}
  </>;
}

function Connections({ sources, refresh, close }: { sources: Source[]; refresh: () => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Connection[]>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState<LoginPrompt>();
  const seq = useRef(0);

  const load = async () => {
    const ticket = ++seq.current;
    try {
      const data = isMock() ? [] : await api.connections();
      if (ticket !== seq.current) return;
      setRows(data);
      if (!data.some((c) => c.login === "pending")) setPrompt(undefined);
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
      const result = await api.connectionAction(id, action);
      await load();
      if (result) setPrompt(result);
      refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };
  const fallback = sources.find((s) => s.platform === "feishu");
  return <dialog className="modal handoff connection-dialog" ref={dialog} aria-label="渠道与插件" onCancel={close}>
    <div className="handoff-head">渠道与插件<button className="handoff-x" aria-label="关闭" onClick={close}><X size={16} /></button></div>
    <div className="handoff-body channel-guide">
      {error && <p role="alert" className="notice">{error}</p>}
      {!rows && !error && <p className="handoff-hint">正在读取连接状态…</p>}
      {rows?.map((c) => {
        const cli = c.platform === "feishu";
        const pending = c.login === "pending";
        return <section className="connection-card" key={c.id}>
          <div className="channel-guide-status">
            <PlatformMark platform={c.platform} size={22} />
            <strong>{c.name}</strong>
            <span className="task-pill">{c.enabled ? STATE_LABEL[c.state] : "已暂停"}</span>
          </div>
          <p className="connection-meta">{cli ? "飞书官方 CLI" : "Persona 插件 · v" + c.version}
            {c.account && <span> · {c.account}</span>}
            {c.last_sync_at && <span> · 上次同步 {new Date(c.last_sync_at).toLocaleString()}</span>}
          </p>
          {c.enabled && <>
            <p className="handoff-hint">{c.can_send ? "支持本人发送和引用回复" : c.blocked || "只读同步 · 可查看历史消息"}</p>
            {cli && <p className="handoff-hint">在具体会话的「消息规则」中选择 Agent，开启本人 /ai 指令。</p>}
            {c.error && c.state !== "syncing" && <p className="notice">{c.error}</p>}
          </>}
          {!c.enabled && !pending && <p className="handoff-hint">{cli ? "暂停后保留历史记录和 CLI 登录态。扫码仅申请读取权限，请使用原账号。" : "启用后会在本机运行这个已登记的插件。"}</p>}
          {!c.enabled && c.settings && <PluginSettings row={c} reload={load} />}
          {c.login === "authorized" && <p role="status">授权完成，点击「启用同步」核对账号并开始同步。</p>}
          {c.login === "failed" && <p role="alert">授权已过期或未完成，请重新扫码。</p>}
          {!cli && c.enabled && c.login && <DeviceLogin row={c} reload={load} />}
          {pending && (prompt ? <div className="connection-qr">
            <img src={"data:image/png;base64," + prompt.png} alt="飞书授权二维码" width={184} height={184} />
            <a href={prompt.url} target="_blank" rel="noreferrer">使用飞书扫码，或打开官方授权页</a>
          </div> : <p>正在等待授权，可取消后重新获取二维码。</p>)}
          <div className="connection-actions">
            {pending ? <button className="btn btn-ghost" disabled={!!busy} onClick={() => act(c.id, "cancel")}>取消授权流程</button> : <>
              <button className="btn btn-ghost" disabled={!!busy} onClick={() => act(c.id, c.enabled ? "pause" : "start")}>
                {c.enabled ? <><Pause size={14} />暂停同步</> : <><Play size={14} />启用同步</>}
              </button>
              {c.enabled && <button className="btn btn-primary" disabled={!!busy || c.state === "syncing" || c.state === "connecting"} onClick={() => act(c.id, "refresh")}>
                <RefreshCw size={14} />{c.state === "syncing" ? "同步中" : "立即同步"}
              </button>}
              {cli && !c.enabled && c.login !== "authorized" && <button className="btn btn-primary" disabled={!!busy} onClick={() => act(c.id, "login")}><QrCode size={14} />扫码登录</button>}
            </>}
            {busy === c.id && <span role="status">处理中…</span>}
          </div>
        </section>;
      })}
      {rows && !rows.some((c) => c.platform === "feishu") && <section className="connection-card">
        <div className="channel-guide-status"><PlatformMark platform="feishu" size={20} /><strong>飞书消息同步</strong>
          <span className="task-pill">{fallback?.state === "disabled" ? "仅历史消息" : fallback ? STATE_LABEL[fallback.state] : "未配置"}</span></div>
        {fallback?.send_blocked && <p className="handoff-hint">{fallback.send_blocked}</p>}
        {(!fallback || fallback.state === "disabled") && <p className="handoff-hint">在本机配置 lark-cli，在 config.yaml 启用 feishu.enabled 后重启服务。</p>}
      </section>}
      {rows && !rows.some((c) => c.platform === "extension") && <p className="handoff-hint">尚未登记本地插件。可在 config.yaml 的 extensions 中登记已审核的 Persona 连接器。</p>}
    </div>
  </dialog>;
}

function DeviceLogin({ row, reload }: { row: Connection; reload: () => Promise<void> }) {
  const [prompt, setPrompt] = useState<LoginPrompt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = row.login === "signed_in";
  const act = async (action: string) => {
    setBusy(true); setError("");
    try {
      const result = await api.connectionAction(row.id, action);
      setPrompt(result?.done ? undefined : result);
      if (result?.done) await reload();
    } catch (e) { setPrompt(undefined); setError((e as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!prompt || active) return;
    const timer = setTimeout(() => act("poll"), (prompt.interval || 5) * 1000 + 200);
    return () => clearTimeout(timer);
  }, [prompt, active]);
  return <>
    {error && <p className="notice">{error}</p>}
    {active ? <button className="btn btn-ghost" disabled={busy} onClick={() => {
      if (confirm("确认退出当前插件账号？历史消息会保留。")) act("logout");
    }}>退出插件账号</button> : prompt ? <div className="connection-qr">
      <a target="_blank" rel="noreferrer" href={prompt.url}>打开 {new URL(prompt.url).hostname} 授权页</a>
      {prompt.user_code && <strong>{prompt.user_code}</strong>}
      <button className="btn btn-ghost" disabled={busy} onClick={() => setPrompt(undefined)}>停止等待</button>
    </div> : <button className="btn btn-ghost" disabled={busy} onClick={() => act("login")}>连接插件账号</button>}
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
