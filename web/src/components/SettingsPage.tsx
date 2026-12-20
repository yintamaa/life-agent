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
  pair: "/pairing", phone: "/api/device/connect", guide: repo + "/blob/main/docs/guide.md", releases: repo + "/releases" };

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
  return <div className="settings-page">
    <div>
      <h1>设置</h1>
      {!isMock() && <Setup selected={new URLSearchParams(location.hash.split("?")[1]).get("setup")} probes={setupProbes} links={setupLinks}/>}
      {!isMock() && <p><a href="/pairing">节点连接与配对 →</a>　管理匹配码、已授权设备和公网中继</p>}
      {isMock() ? <p>示例模式不读取服务端配置。</p>
        : <ConfigForm groups={groups} load={load} save={save}/>}
      <details>
        <summary>当前浏览器</summary>
        <PreferenceFields pages={pages} value={value} onChange={onChange}/>
      </details>
    </div>
  </div>;
}
