import { tr } from "@life-agent/language/locale";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import "./channels.css";

type Channel = {
  id: string;
  platform: string;
  state: string;
  counts?: { all?: number; alert?: number };
};

export function hasLocalChats(source: Channel) {
  return !!(source.counts?.all || source.counts?.alert);
}

// Only compare completed responses. A managed but paused extension also
// appears in the source list and can still have a full local archive.
export function channelGroups<T extends Channel>(sources: readonly T[], managed: readonly Channel[]) {
  const ids = new Set(managed.map(row => row.id));
  const other = sources.filter(row => !ids.has(row.id));
  const active = other.filter(row => row.state !== "disabled");
  const history = other.filter(row => row.state === "disabled" && hasLocalChats(row));
  return {
    active, history,
    configured: active.length + managed.length,
    missingFeishu: ![...managed, ...sources].some(row => row.platform === "feishu"),
  };
}

/** Guidance for an absent connector. No installation, login or authorization. */
export function FeishuRecovery({ icon, history = false }: { icon: ReactNode; history?: boolean }) {
  return <details className="feishu-recovery">
    <summary><span className="channel-icon" aria-hidden>{icon}</span><b>{tr("飞书")}</b><span>{history ? tr("仅本地历史") : tr("未配置")}</span>
      <span className="recovery-toggle">{tr("如何恢复")}<ChevronDown size={15} aria-hidden/></span>
    </summary>
    <div>
      <p>{tr("当前工作台没有接入飞书插件。登录飞书客户端不会自动同步到这里。")}</p>
      <ol>
        <li>{tr("先确认连的是之前使用的工作台。手机可在「手机设置」核对电脑。")}</li>
        <li>{tr("在电脑上检查")} <code>config.yaml</code>{tr("。确认")} <code>extensions</code> {tr("中有原来的 LarkAgentX 插件，")}<code>data_dir</code> {tr("指向原数据目录。不要覆盖现有数据。")}</li>
        <li>{tr("改过配置后，等任务结束再重启工作台。在「渠道管理」确认飞书状态。若显示「待登录」，请本人扫码。")}</li>
      </ol>
    </div>
  </details>;
}
