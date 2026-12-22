import { isMock, postJSON, req } from "../api";
import { AppearancePicker } from "../packages/appearance";
import { ConfigForm, PreferenceFields, type Preferences, type Snapshot, type Change } from "../packages/preferences";
import "./settings.css";

const headers = { "X-Lifeagent-Admin": "1" };
const load = () => req<Snapshot>("/api/settings", { headers });
const save = (change: Change) => postJSON<Snapshot>("/api/settings", change, headers);
const groups = [
  { id: "triage", title: "消息规则", hint: "保存后用于新收到的消息，已有分类保持不变。", expanded: true },
  { id: "node", title: "本机并发与审批", hint: "保存后需重启服务。请等任务结束后再重启。" },
  { id: "team", title: "团队任务上限", hint: "重启服务后生效。" },
  { id: "assistant", title: "小刺督办与换代", hint: "重启服务后生效。" },
];

export function SettingsPage({ pages, value, onChange }: {
  pages: { key: string; label: string }[];
  value: Preferences;
  onChange: (next: Preferences) => void;
}) {
  return <div className="settings-page">
    <div>
      <h1>设置</h1>
      {isMock() ? <p>示例模式不读取服务端配置。</p>
        : <ConfigForm groups={groups} load={load} save={save}/>}
      <section className="settings-appearance" aria-label="外观设置">
        <AppearancePicker variant="row" />
      </section>
      <details>
        <summary>当前浏览器</summary>
        <PreferenceFields pages={pages} value={value} onChange={onChange}/>
      </details>
    </div>
  </div>;
}
