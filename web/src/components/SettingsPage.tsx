import { ArrowUpRight, Bell, Monitor, MessagesSquare } from "lucide-react";
import { AppearancePicker } from "../packages/appearance";
import { PreferenceFields, type Preferences } from "../packages/preferences";
import { InboxTriage } from "./InboxTriage";
import { PushControl } from "./PushControl";
import "./settings.css";

export function SettingsPage({ pages, value, onChange }: {
  pages: { key: string; label: string }[];
  value: Preferences;
  onChange: (next: Preferences) => void;
}) {
  return <div className="settings-scroll">
    <div className="settings-content">
      <h1>设置</h1>
      <section>
        <h2><Monitor size={17}/>工作台</h2>
        <div className="settings-row">外观与主题<AppearancePicker /></div>
        <PreferenceFields pages={pages} value={value} onChange={onChange}/>
      </section>
      <section>
        <h2><MessagesSquare size={17}/>消息</h2>
        <div className="settings-row">渠道与插件
          <a className="btn btn-ghost" href="#/messages?channels=1">接入渠道<ArrowUpRight size={15}/></a>
        </div>
        <div className="settings-row">消息分拣与模型<InboxTriage /></div>
      </section>
      <section>
        <h2><Bell size={17}/>设备通知</h2>
        <PushControl showUnsupported />
      </section>
    </div>
  </div>;
}
