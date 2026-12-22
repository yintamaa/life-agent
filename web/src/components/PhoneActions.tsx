import { RefreshCw, ShieldCheck, Smartphone } from "lucide-react";
import { phoneMenu, phoneSettings } from "../packages/phone";

// Real links preserve the main-frame user gesture required by both shells.
export function PhoneActions({ approvals = 0, settingsLabel = "手机设置", onReload }: {
  approvals?: number; settingsLabel?: string; onReload?: () => void;
}) {
  if (!phoneMenu()) return null;
  return <nav className="phone-actions" aria-label="本机操作">
    <a href="life-agent://phone/approvals"><ShieldCheck size={19}/>待我审批
      {approvals > 0 && <span className="nav-badge is-alert">{approvals}</span>}</a>
    <a href={phoneSettings()}><Smartphone size={19}/>{settingsLabel}</a>
    <a href="life-agent://phone/reload" onClick={() => { if (onReload) setTimeout(onReload, 0); }}><RefreshCw size={18}/>刷新</a>
  </nav>;
}
