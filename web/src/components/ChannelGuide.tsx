import { tr } from "@life-agent/language/locale";
import { Power, Settings2, QrCode, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Connection, type LoginPrompt } from "../api";
import { channelGroups, FeishuRecovery as Recovery, hasLocalChats } from "../packages/inbox/channels";
import { PlatformMark, STATE_LABEL } from "../platform";
import { waitingForPhone } from "./SourceStrip";
import { FeishuSettings } from "./FeishuContent";
import type { Source } from "../types";

type GuideProps = {
  sources: Source[];
  sourceState: "loading" | "ready" | "error";
  refresh: () => void;
  loginID?: string;
  showSource: (id: string, action: "login" | "history") => void;
};

export function FeishuRecovery({ history }: { history?: boolean }) {
  return <Recovery icon={<PlatformMark platform="feishu" size={22}/>} history={history}/>;
}

export function ChannelGuide({ initiallyOpen, sources, sourceState, refresh, loginID, showSource }: GuideProps & { initiallyOpen?: boolean }) {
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
  const feishu = sourceState === "ready" && sources.find((s) => s.platform === "feishu" && s.state !== "disabled" && s.can_login);
  return <>
    {feishu && !loginID && <button className="btn btn-primary inbox-login" onClick={() => showSource(feishu.id, "login")}>
      <QrCode size={15} />{tr("飞书扫码登录")}
    </button>}
    <button ref={trigger} className="btn btn-ghost channel-guide-button" onClick={() => setOpened(true)} aria-label={tr("渠道管理")} title={tr("查看渠道状态与恢复方法")}><Settings2 size={15} />{tr("渠道管理")}</button>
    {opened && <Connections sourceState={sourceState} sources={sources} refresh={refresh} loginID={loginID}
      showSource={showSource} close={dismiss} />}
  </>;
}

function ConfiguredSource({ source, readOnly, onHistory }: { source: Source; readOnly?: boolean; onHistory?: () => void }) {
  return <section className="connection-card">
    <div className="channel-guide-status">
      <PlatformMark platform={source.platform} size={22} />
      <strong>{source.name}</strong>
      <span className="task-pill">{waitingForPhone(source) ? tr("等待首次上报") : STATE_LABEL[source.state]}</span>
    </div>
    {!readOnly && <p className="handoff-hint">{source.send_blocked || (source.can_send ? tr("已开启发送，实际投递未验证") : tr("只读"))}
      {source.platform === "sms" || source.platform === "notification" ? " " + tr("· 在「设置 → 手机消息接收」中管理") : " " + tr("· 在 config.yaml 中管理")}</p>}
    {source.state === "error" && source.error && <p className="notice">{source.error}</p>}
    {onHistory && <button className="btn btn-ghost" onClick={onHistory}>{tr("查看本地历史")}</button>}
  </section>;
}

function Connections({ sources, sourceState, refresh, close, loginID, showSource }: GuideProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loadError, setLoadError] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [rows, setRows] = useState<Connection[]>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const seq = useRef(0);
  const loading = useRef(false);

  const load = async () => {
    const ticket = ++seq.current;
    loading.current = true;
    try {
      const data = await api.connections();
      if (ticket !== seq.current) return;
      setLoadError("");
      setReadOnly(false);
      setRows(data);
    } catch (e) {
      if (ticket !== seq.current) return;
      setRows(undefined);
      setReadOnly(e instanceof ApiError && e.status === 403);
      setLoadError((e as Error).message || tr("请检查与工作台的连接。"));
    } finally {
      if (ticket === seq.current) loading.current = false;
    }
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    void load();
    // A slow request must get a chance to finish before the next poll.
    const timer = setInterval(() => { if (!loading.current) void load(); }, 3000);
    return () => { clearInterval(timer); ++seq.current; el.close(); };
  }, []);
  const act = async (id: string, action: string) => {
    if (busy) return;
    setBusy(id); setError(""); ++seq.current; loading.current = true;
    try {
      await api.connectionAction(id, action);
      await load();
      refresh();
    } catch (e) { loading.current = false; setError((e as Error).message); }
    finally { setBusy(""); }
  };
  const groups = rows && sourceState === "ready" ? channelGroups(sources, rows) : undefined;
  const viewHistory = (source: Source) => {
    close();
    showSource(source.id, "history");
  };
  return <dialog className="modal handoff connection-dialog" ref={dialog} aria-label={tr("渠道管理")} onCancel={close}>
    <div className="handoff-head">{tr("渠道管理")}<button className="handoff-x" aria-label={tr("关闭")} onClick={close}><X size={16} /></button></div>
    <div className="handoff-body channel-guide">
      {error && <p role="alert" className="notice">{error}</p>}
      {readOnly ? <p role="status" className="handoff-hint">{tr("此设备只能查看渠道。请在运行工作台的电脑上管理连接。")}
        <button className="btn btn-ghost" onClick={() => { refresh(); void load(); }}>{tr("重新检查")}</button></p>
        : loadError && <p role="alert" className="notice">{tr("插件状态读取失败。")}{loadError}
        <button className="btn btn-ghost" onClick={() => void load()}>{tr("重试")}</button></p>}
      {loadError && sourceState === "ready" && sources.map(s => <ConfiguredSource key={s.id} source={s} readOnly
        onHistory={s.state === "disabled" && hasLocalChats(s) ? () => viewHistory(s) : undefined}/>)}
      {sourceState === "error" && <p role="alert" className="notice">{tr("渠道状态加载失败。")}
        <button className="btn btn-ghost" onClick={refresh}>{tr("重试")}</button></p>}
      {(!rows && !loadError || sourceState === "loading") && <p className="handoff-hint">{tr("正在读取连接状态…")}</p>}
      {groups && groups.configured > 0 && <h3>{tr("已配置渠道")} <span>{groups.configured}</span></h3>}
      {rows?.map((c) => (
        <section className="connection-card" key={c.id}>
          <div className="channel-guide-status">
            <PlatformMark platform={c.platform} size={22} />
            <strong>{c.name}</strong>
            <span className="task-pill">{!c.enabled ? tr("已停用") : c.login === "available" ? tr("待登录") : STATE_LABEL[c.state]}</span>
          </div>
          <p className="connection-meta">{tr("Persona 插件 · v")}{c.version}
            {c.account && <span> · {c.account}</span>}
            {c.last_sync_at && <span> {tr("· 上次同步")} {new Date(c.last_sync_at).toLocaleString()}</span>}
          </p>
          {c.enabled && <>
            {c.login === "available" && <p className="handoff-hint">{c.platform === "feishu" ? c.error || tr("请使用手机飞书扫码登录。") : tr("请先登录以接收新消息。")}</p>}
            {c.state === "ok" && c.login !== "available" && <p className="handoff-hint">{c.can_send ? tr("已连接。已开启发送，实际投递未验证。") : tr("已连接。此连接当前未启用发送。")}{tr("停用后不再接收新消息，本地记录会保留。")}{c.platform === "feishu" && c.login === "signed_in" && tr("重启后会自动恢复有效登录。")}</p>}
            {c.error && c.state === "error" && c.login !== "available" && <p className="notice">{c.error}</p>}
          </>}
          {!c.enabled && <p className="handoff-hint">{c.platform === "feishu" ? tr("飞书已停用，无法扫码或接收新消息。点击「启用飞书」后可重新连接。") : tr("已停止接收新消息。")}{tr("本地历史记录仍可查看，重启服务不会自动启用。")}</p>}
          {c.platform === "feishu" && <FeishuSettings inline />}
          {!c.enabled && c.settings && <PluginSettings row={c} reload={load} />}
          {c.enabled && c.login && (c.platform === "feishu" && c.login === "available"
            ? <button className="btn btn-primary" onClick={() => {
                close();
                if (loginID !== c.id) showSource(c.id, "login");
              }}><QrCode size={15} />{loginID === c.id ? tr("返回消息页扫码") : tr("扫码登录")}</button>
            : <DeviceLogin key={c.login} row={c} reload={async () => { await load(); refresh(); }} />)}
          <div className="connection-actions">
            {(!c.enabled || c.login === "available") && sources.some(s => s.id === c.id && hasLocalChats(s)) &&
              <button className="btn btn-ghost" onClick={() => viewHistory(c)}>{tr("查看本地历史")}</button>}
            <button className={c.enabled ? "btn btn-ghost" : "btn btn-primary"} disabled={!!busy}
              onClick={() => act(c.id, c.enabled ? "pause" : "start")}>
              <Power size={14} />{c.enabled ? tr("停用") : tr("启用")}{c.platform === "feishu" ? tr("飞书") : tr("此渠道")}
            </button>
            {c.enabled && c.login !== "available" && <button className="btn btn-primary" disabled={!!busy || c.state === "syncing" || c.state === "connecting"} onClick={() => act(c.id, "refresh")}>
              <RefreshCw size={14} />{c.state === "syncing" ? tr("同步中") : tr("重新连接")}
            </button>}
            {busy === c.id && <span role="status">{tr("处理中…")}</span>}
          </div>
        </section>
      ))}
      {groups?.active.map(s => <ConfiguredSource key={s.id} source={s} readOnly={s.id.startsWith("extension:")}/>)}
      {groups?.configured === 0 && <p role="status" className="handoff-hint">{tr("当前工作台没有配置消息渠道。")}</p>}
      {groups?.history.map(s => <section className="connection-card" key={s.id}>
        {s.platform === "feishu" ? <FeishuRecovery history/> :
          <div className="channel-guide-status"><PlatformMark platform={s.platform} size={22}/><strong>{s.name}</strong><span className="task-pill">{tr("仅本地历史")}</span></div>}
        <button className="btn btn-ghost" onClick={() => viewHistory(s)}>{tr("查看本地历史")}</button>
      </section>)}
      {(groups?.missingFeishu || (readOnly && sourceState === "ready" && !sources.some(s => s.platform === "feishu"))) &&
        <FeishuRecovery/>}
    </div>
  </dialog>;
}

export function FeishuLogin({ source, refresh, showHistory }: {
  source: Source; refresh: () => void; showHistory?: () => void;
}) {
  return <section className="feishu-login" aria-label={tr("飞书扫码登录")}>
    <div className="feishu-login-content">
      <h2><PlatformMark platform="feishu" size={26} />{tr("登录飞书")}</h2>
      {source.error && <p className="handoff-hint">{source.error}</p>}
      <DeviceLogin row={source} inline reload={refresh} />
      {showHistory && <button className="btn btn-ghost" onClick={showHistory}>{tr("查看本地历史消息")}</button>}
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
      setError(tr("二维码已过期，请重新获取"));
    }, Math.max(0, prompt.expires_at - Date.now()));
    return () => clearTimeout(timer);
  }, [prompt?.expires_at, active]);

  return <>
    {error && <p className="notice" role="alert">{error}</p>}
    {finishing ? <p role="status">{active ? tr("正在退出…") : tr("已确认，正在同步账号…")}</p> : active ? <button className="btn btn-ghost" disabled={!!busy} onClick={() => {
      if (confirm(tr("退出「{0}」后需要重新登录，本地历史记录会保留。确认退出？", row.name))) act("logout");
    }}>{tr("退出")}{row.platform === "feishu" ? tr("飞书") : tr("当前")}{tr("账号")}</button> : prompt || busy === "login" ? <div className="connection-qr">
      {prompt?.png ? <>
        {inline && <p>{tr("请用手机飞书「扫一扫」扫描下方二维码")}</p>}
        <img src={"data:image/png;base64," + prompt.png} alt={row.name + tr("登录二维码")} width={inline ? 280 : 200} height={inline ? 280 : 200} />
        <strong role="status">{prompt.issuer} {tr("· 等待手机确认")}</strong>
        <p className="handoff-hint">{inline && !prompt.url ? tr("确认后会在本机加密保存登录信息，重启后自动恢复。退出飞书账号会清除登录信息。") : tr("请使用手机扫码，核对授权信息后确认登录。")}</p>
        {prompt.url && <a target="_blank" rel="noreferrer" href={prompt.url}>{tr("打开")} {new URL(prompt.url).hostname} {tr("授权页")}</a>}
        {prompt.user_code && <strong>{prompt.user_code}</strong>}
      </> : <p className="qr-wait" role="status">{tr("正在获取登录二维码…")}</p>}
      <div className="connection-actions">
        {prompt && <button className="btn btn-ghost" disabled={!!busy} onClick={() => act("login")}><RefreshCw size={14} />{tr("刷新二维码")}</button>}
        <button className="btn btn-ghost" onClick={stop}>{tr("取消登录")}</button>
      </div>
    </div> : <button className="btn btn-primary" disabled={!!busy} onClick={() => act("login")}><QrCode size={15} />{tr("扫码登录")}</button>}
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
      await reload(); setPending({}); setMessage(tr("已保存，启用后生效"));
    } catch (e) { setMessage((e as Error).message); }
    finally { setSaving(false); }
  }}>
    {fields.map((f) => <label key={f.name} className="template-field">{f.title}
      <select disabled={saving} value={pending[f.name] ?? f.value} onChange={(e) => {
        setMessage(""); setPending({ ...pending, [f.name]: e.target.value });
      }}>
        {f.options.map((v) => <option key={v} value={v}>{v === "true" ? tr("开启") : v === "false" ? tr("关闭") : v}</option>)}
      </select>
    </label>)}
    <button className="btn btn-ghost" disabled={saving || !Object.keys(pending).length}>{tr("保存设置")}</button>
    {message && <span role="status" className="handoff-hint">{message}</span>}
  </form>;
}
