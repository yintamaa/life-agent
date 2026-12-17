import { ArrowUpRight, Bell, Bot, Monitor, MessagesSquare } from "lucide-react";
import { AppearancePicker } from "../packages/appearance";
import { PreferenceFields, SettingsBrowser, type Preferences } from "../packages/preferences";
import { InboxTriage } from "./InboxTriage";
import { PushControl } from "./PushControl";
import "./settings.css";

export function SettingsPage({ pages, value, onChange, selected, open }: {
  pages: { key: string; label: string }[];
  value: Preferences;
  onChange: (next: Preferences) => void;
  selected: string | null;
  open: (id: string | null) => void;
}) {
  return <SettingsBrowser selected={selected} open={open} categories={[
    { id: "general", title: "通用与外观", hint: "默认打开页、侧栏会话、任务与节点刷新间隔、主题配色和深浅色",
      icon: <Monitor size={17}/>, content: <>
        <section className="settings-block">
          <h3>工作台</h3>
          <PreferenceFields pages={pages} value={value} onChange={onChange}/>
        </section>
        <section className="settings-block">
          <div className="settings-row">外观与主题<AppearancePicker /></div>
        </section>
      </> },
    { id: "assistant", title: "小刺与模型", hint: "运行时、对话模型、推理强度",
      icon: <Bot size={17}/>, content: <section className="settings-block">
        <div className="settings-row">对话模型<a className="btn btn-ghost" href="#/xiaoci">前往小刺<ArrowUpRight size={15}/></a></div>
        <p>在对话输入框下方选择运行时、模型和推理强度，发送下一条消息时生效。</p>
      </section> },
    { id: "messages", title: "消息与渠道", hint: "接入渠道、插件、飞书、消息分拣与模型",
      icon: <MessagesSquare size={17}/>, content: <section className="settings-block">
        <div className="settings-row">渠道与插件
          <a className="btn btn-ghost" href="#/messages?channels=1">接入渠道<ArrowUpRight size={15}/></a>
        </div>
        <div className="settings-row">消息分拣与模型<InboxTriage /></div>
      </section> },
    { id: "notifications", title: "通知", hint: "设备推送、任务完成和审批提醒",
      icon: <Bell size={17}/>, content: <section className="settings-block">
        <h3>设备通知</h3>
        <PushControl showUnsupported />
      </section> },
  ]}/>;
}
