import { tr } from "@life-agent/language/locale";
import { ChevronDown, Smartphone } from "lucide-react";
import "./channels.css";

export type Receiver = { ingest: boolean; manage?: boolean; pairing?: boolean };
type Source = { id: string; platform: string; state: string; last_sync_at?: string | null; counts?: {all?: number} };

// A mobile receiver can exist before it has received anything.
export function waitingForPhone(s: Source) {
  return (s.platform === "sms" || s.platform === "notification") && s.state === "connecting" && !s.last_sync_at;
}

export function awaitingFirstMessage(sources: Source[], filters: string[]) {
  const visible = filters.length ? sources.filter(s => filters.includes(s.id)) : sources;
  return visible.length > 0 && visible.every(s => waitingForPhone(s) && !s.counts?.all);
}

export function ReceiverSummary({ info }: { info?: Receiver | null }) {
  return <summary>
    <span className="channel-icon" aria-hidden><Smartphone size={20}/></span>
    <b>{tr("Android 短信和通知")}</b>
    <span className="recovery-toggle">{info === undefined ? tr("检查中") : !info ? tr("检查失败") : info.ingest ? tr("已开启") : tr("未开启")}
      <ChevronDown size={15} aria-hidden/></span>
  </summary>;
}

export function ReceiverHelp({ info, platform, settings, phone, retry }: {
  info?: Receiver | null; platform: "ios" | "android" | "web"; settings: string; phone?: string; retry: () => void;
}) {
  if (info === undefined) return <span>{tr("正在检查电脑接收状态…")}</span>;
  if (info === null) return <span>{tr("暂时无法检查电脑是否接收手机消息。")}
    <button type="button" className="btn btn-ghost" onClick={retry}>{tr("重试")}</button></span>;
  const manager = !!(info.manage || info.pairing);
  return <>
    {platform === "ios" && <span>{tr("iOS 无法读取其他 App 的通知和短信收件箱。这里可查看电脑已接入的消息。")}</span>}
    {info.ingest ? <>
      <span>{tr("电脑已开启接收。请在 Android 的「手机设置」选择短信或应用通知，检查对应的开关、系统权限和待上传条数。")}</span>
      {platform === "android" && phone && <a className="btn btn-ghost" href={phone}>{tr("打开手机设置")}</a>}
    </> : <>
      <span>{tr("电脑未开启 Android 消息接收。要同步短信或通知，请先在电脑的「设置 → 手机消息接收」中开启并重启工作台，再由安卓手机选择来源和授权。")}</span>
      {manager && <a className="btn btn-ghost" href={settings}>{tr("查看手机消息接收设置")}</a>}
    </>}
  </>;
}
