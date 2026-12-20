import { PairingURL } from "../packages/desk";
import { RUNTIME_LABEL } from "../lib/task";
import { isAndroidApp } from "../lib/push";
import { pairedPhone } from "../packages/phone";
import { useContext, useState, useEffect } from "react";
import { Setup } from "../packages/onboarding";
import { api, ApiError, isMock, postJSON, req } from "../api";
import { ConfigForm, PreferenceFields, type Preferences, type Snapshot, type Change } from "../packages/preferences";
import "./settings.css";

const setupProbes = {
  agents: async () => {
    try { return await api.nodes(); }
    catch (error) {
      if (error instanceof ApiError && error.status === 503 && error.message.includes("未启用 Agent")) return [];
      throw error;
    }
  },
  channels: () => api.sources(),
  phone: () => req<{ingest: boolean; stream: boolean}>("/api/device/info"),
};
const repo = "https://github.com/yintamaa/life-agent";
const setupLinks = { downloads: "https://yintamaa.github.io/life-agent/", agent: "#/new", channels: "#/messages?channels=1", personal: "#/personal",
  guide: repo + "/blob/main/docs/guide.md", settings: "#/settings",
  step: (id: string) => "#/settings?setup=" + id,
  toolName: (id: string) => RUNTIME_LABEL[id] ?? id,
  phoneURL: location.protocol === "https:" && !["localhost","127.0.0.1","[::1]"].includes(location.hostname) ? location.origin + location.pathname : undefined };

const headers = { "X-Lifeagent-Admin": "1" };
const load = () => req<Snapshot>("/api/settings", { headers });
const save = (change: Change) => postJSON<Snapshot>("/api/settings", change, headers);
const groups = [
  { id: "triage", title: "消息规则", hint: "保存后用于新收到的消息，已有分类保持不变。", expanded: true },
  { id: "node", title: "本机并发与审批", hint: "保存后需重启服务。请等任务结束后再重启。" },
  { id: "team", title: "团队任务上限", hint: "重启服务后生效。" },
  { id: "assistant", title: "任务跟进与对话交接", hint: "重启服务后生效。" },
];

export function SettingsPage({ pages, value, onChange }: {
  pages: { key: string; label: string }[];
  value: Preferences;
  onChange: (next: Preferences) => void;
}) {
  const pairing = useContext(PairingURL);
  const paired = pairedPhone();
  const mobile = isAndroidApp() || paired;
  const [manager,setManager] = useState(false);
  useEffect(() => {
    if (!paired) return;
    let keep = true;
    const refresh = () => req<{manage: boolean}>("/api/device/info").then(status => {
      if (keep) setManager(status.manage);
    }).catch(() => { if (keep) setManager(false); });
    void refresh();
    const handle = setInterval(refresh, 5000);
    return () => { keep = false; clearInterval(handle); };
  }, [paired]);
  const selected = new URLSearchParams(location.hash.split("?")[1]).get("setup");
  const step = mobile && selected === "phone" ? null : selected;
  const focused = !isMock() && step && ["agent","channels","phone","history"].includes(step);
  return <div className="settings-page" key={step}>
    <div>
      {!focused && !pairing && <h1>设置</h1>}
      {!isMock() && <Setup paired={mobile} selected={step} probes={setupProbes} links={{ ...setupLinks, pair: pairing, phone: pairing }}/>}
      {!focused && <>
      {!isMock() && !mobile && <p>
        {pairing && <><a href={pairing} target="_blank" rel="noopener noreferrer">设备配对</a>　·　</>}
        <a href={setupLinks.guide} target="_blank" rel="noreferrer">配置说明 ↗</a>
      </p>}
      {mobile && <section className="setup-check">
        <h2>已连接电脑工作台</h2>
        <p>手机采集、通知和重新配对在右上角菜单的「手机设置」里。</p>
        {paired && !manager && <p>要在手机管理工作台，请点电脑工作台右上角的「设备配对」，找到本机后点「允许管理」。</p>}
        {!paired && <p>沿用旧版连接。要使用设备配对，请在电脑生成配对码，再在「手机设置」里重新配对。</p>}
        <a href="#/agents">打开 Agent 工作台 →</a>
      </section>}
      {isMock() ? <p>示例模式不读取服务端配置。</p>
        : (!paired || manager) && <ConfigForm groups={groups} load={load} save={save}/>}
      <details>
        <summary>{mobile ? "这台手机的偏好" : "当前浏览器"}</summary>
        <PreferenceFields pages={pages} value={value} onChange={onChange}/>
      </details>
      </>}
    </div>
  </div>;
}
