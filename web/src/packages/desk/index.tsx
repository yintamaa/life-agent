import { createContext, useContext, useEffect, useState, useRef, type ReactNode } from "react";
import { Activity, QrCode, WifiOff, X } from "lucide-react";
import { LanguageButton, tr, locale } from "@life-agent/language";
import "./desk.css";

// Only the host knows whether this browser can manage local devices.
export const PairingURL = createContext<string | undefined>(undefined);

// The host supplies the local recovery entry. A regular browser cannot
// choose a native route or start a new pairing on behalf of a phone.
export function ConnectionNotice({ message, settings, checking, retry }: {
  message: string; settings?: string; checking: boolean; retry: () => void;
}) {
  return <div className="desk-recovery">
    <WifiOff size={16} aria-hidden/>
    <span role="status">{message}</span>
    <button type="button" disabled={checking} onClick={retry}>
      <span aria-hidden={checking}>{tr("重试")}</span>
      <span aria-hidden={!checking}>{tr("检测中…")}</span>
    </button>
    {settings && <a href={settings}>{tr("手机设置")}</a>}
  </div>;
}

export function DeskActions() {
  const pairing = useContext(PairingURL);
  return <div className="desk-actions">
    {pairing && <a className="desk-pair" href={pairing}
      title={tr("连接手机或另一台电脑")}>
      <QrCode size={17} aria-hidden/><span>{tr("设备配对")}</span>
    </a>}
    <LanguageButton/>
  </div>;
}

export function ActivityDrawer({ label, children, dialogRef }: {
  label: string; children: (close: () => void) => ReactNode; dialogRef?: React.RefObject<HTMLDialogElement>;
}) {
  const ownRef = useRef<HTMLDialogElement>(null);
  const ref = dialogRef ?? ownRef;
  return <>
    <button className="desk-trigger" title={label} aria-label={label} aria-haspopup="dialog" onClick={() => ref.current?.showModal()}>
      <Activity size={16}/><span>{label}</span>
    </button>
    <dialog className="desk-drawer" ref={ref} aria-label={tr("运行概览")}
      onClick={e => {
        if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left)
          ref.current?.close();
      }}>
      <header>{tr("运行概览")}<button aria-label={tr("关闭概览")} onClick={() => ref.current?.close()}><X size={18}/></button></header>
      {children(() => ref.current?.close())}
    </dialog>
  </>;
}

export function Overview({ title, meta, children, mascot }: {
  title: string; meta: ReactNode; children: ReactNode; mascot: ReactNode;
}) {
  return <section className="desk-landscape">
    <div><div className="desk-meta">{meta}</div><h1>{title}</h1>{children}</div>
    <div className="desk-art" aria-hidden="true">
      <svg viewBox="0 0 420 160" preserveAspectRatio="xMaxYMax meet">
        <circle cx="298" cy="67" r="42" fill="#efac63"/>
        <path d="M130 73h62m-45-7h27m137-32h61m-40-6h18" stroke="#fff9e8" strokeWidth="5" strokeLinecap="round"/>
        <path fill="#e6bb88" d="M0 158L132 97l47 9 67-31 80 28 94-53v110H0Z"/>
        <path fill="#abaf83" d="M18 160q114-87 227-46t175-8v54Z"/>
        <path fill="#708770" d="M130 160q86-47 172-44t118-35v79Z"/>
        <path fill="#475f50" d="M110 160q115-45 203-26t107-8v34Z"/>
        {[ [132,125,0.55],[155,115,.8],[176,128,.5],[351,105,.7],[376,78,1.1],[402,63,1.4] ].map(([x,y,k]) =>
          <path key={x} transform={`translate(${x} ${y}) scale(${k})`} fill="#405b4b" d="M0 0l-9 21h5l-11 18h6l-10 18h17v12h4V57h17L9 39h6L4 21h5Z"/>)}
        <path d="M192 51q6 0 9 5 3-6 9-7m6-10q4 0 6 4 2-4 6-5" fill="none" stroke="#805942" strokeWidth="2" strokeLinecap="round"/>
      </svg>
      {mascot}
    </div>
  </section>;
}

// A regular browser cannot use the paired native tunnel. Show the Hub's
// own checks without exposing the local-only controls or claiming a route.
const strategy = { lan:"局域网", tailscale:"Tailscale", relay:"公网中继" };
const state = { unconfigured:"未配置", idle:"未启用", checking:"检测中", online:"可用", offline:"不可达", revoked:"授权失效" };
export interface ConnectionCheck {
  Kind: keyof typeof strategy; State: keyof typeof state; LatencyMS?: number; CheckedAt?: number;
}

export function HubPathList({ checks }: { checks: ConnectionCheck[] }) {
  return <dl className="desk-paths">{checks.map(c => <div key={c.Kind}>
    <dt>{tr(strategy[c.Kind])}</dt>
    <dd data-state={c.State}>{tr(state[c.State] || "待检测")}{c.LatencyMS ? " · " + c.LatencyMS + " ms" : ""}</dd>
    <dd>{c.CheckedAt ? new Date(c.CheckedAt * 1000).toLocaleTimeString(locale(), {hour12:false}) : ""}</dd>
  </div>)}</dl>;
}

export function HubConnections({ read }: { read: (signal: AbortSignal) => Promise<{ checks?: ConnectionCheck[] }> }) {
  const [checks, setChecks] = useState<ConnectionCheck[]>();
  const [refresh, setRefresh] = useState(0);
  const [latency, setLatency] = useState<number>();
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    async function load() {
      setChecking(true);
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const start = performance.now();
      try {
        const info = await read(controller.signal);
        if (live) {
          setChecks(info.checks || []);
          setLatency(Math.max(1, Math.round(performance.now() - start)));
        }
      } catch { if (live) setLatency(0); }
      finally { clearTimeout(timeout); }
      if (live) { setChecking(false); timer = setTimeout(load, 20_000); }
    }
    const recheck = () => setRefresh(n => n + 1);
    window.addEventListener("online", recheck);
    void load();
    return () => { live = false; clearTimeout(timer); controller.abort(); window.removeEventListener("online", recheck); };
  }, [read, refresh]);
  return <section className="desk-connections">
    <h2>{tr("连接状态")}</h2>
    {latency === 0 ? <p role="alert">{tr("浏览器暂时连不上工作台，请检查网络和电脑。恢复后会自动重试。")}</p>
      : latency === undefined ? <p role="status">{tr("正在读取…")}</p>
      : <>
        <strong>{tr("浏览器已连接 ·")} {latency} ms</strong>
        <p>{tr("浏览器沿用当前网址。以下是 Hub 自测结果。手机先在当前 Wi-Fi 下打开「手机设置 → 连接状态」，点「立即检测」。等 Tailscale 或公网中继可用后，再切到手机流量复测。")}</p>
        {checks?.length ? <HubPathList checks={checks}/> : <p>{tr("Hub 暂未提供连接状态，请在电脑上检查工作台版本。")}</p>}
      </>}
    <button className="btn btn-ghost" type="button" disabled={checking} onClick={() => setRefresh(n => n + 1)}>
      {checking ? tr("检测中…") : tr("刷新状态")}
    </button>
  </section>;
}
