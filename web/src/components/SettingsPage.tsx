import { tr } from "@life-agent/language/locale";
import { LanguageButton } from "@life-agent/language";
import { PairingSettings } from "./PairingSettings";
import { DeskActions, PairingURL, HubConnections, type ConnectionCheck } from "../packages/desk";
import { effortName } from "../packages/model-picker";
import { RUNTIME_LABEL } from "../lib/task";
import { isAndroidApp, isIOSApp } from "../lib/push";
import { pairedPhone, phoneMenu, phoneSettings } from "../packages/phone";
import { PhoneActions } from "./PhoneActions";
import { useContext, useState, useEffect, useLayoutEffect, useRef } from "react";
import { Setup, useConnectionStatus } from "../packages/onboarding";
import { ProjectTools } from "./RuntimeTools";
import { api, ApiError, postJSON, req, watchNodes } from "../api";
import { ArrowLeft, Bot, Wifi, Clock3, Gauge, Inbox, MessageSquare, QrCode, Settings2, Smartphone, Sparkles, Users, BookOpen, History } from "lucide-react";
import { AppearancePicker } from "../packages/appearance";
import { PushControl } from "./PushControl";
import { ConfigForm, PreferenceFields, SettingsDirectory, durationLabel, useConfigEditor,
  type Category, type Preferences, type Snapshot, type Change, type SettingLink } from "../packages/preferences";
import "./settings.css";

const readConnections = (signal: AbortSignal) => req<{ checks?: ConnectionCheck[] }>("/api/device/info", { signal });

const setupProbes = {
  watchAgents: watchNodes,
  agents: async () => {
    try { return await api.nodes(); }
    catch (error) {
      if (error instanceof ApiError && error.status === 503 && error.message.includes("未启用 Agent")) return [];
      throw error;
    }
  },
  recheckAgents: async (current: Awaited<ReturnType<typeof api.nodes>>) => {
    for (const device of current) {
      if (device.online && device.local) await api.changeTool({ node: device.name, action: "refresh" });
    }
  },
  // The Hub includes disconnected local archives only with per-source counts.
  channels: () => api.sources(true),
  phone: () => req<{ingest: boolean; stream: boolean}>("/api/device/info"),
};
const repo = "https://github.com/yintamaa/moki-xiaoci";
const setupLinks = { ios: repo + "/blob/main/docs/ios.md", downloads: "https://yintamaa.github.io/moki-xiaoci/", agent: "#/new", channels: "#/messages?channels=1", personal: "#/personal",
  guide: repo + "/blob/main/docs/guide.md", settings: "#/settings",
  step: (id: string) => "#/settings?setup=" + id,
  toolName: (id: string) => RUNTIME_LABEL[id] ?? id,
  phoneURL: location.protocol === "https:" && !["localhost","127.0.0.1","[::1]"].includes(location.hostname) ? location.origin + location.pathname : undefined };

const headers = { "X-Lifeagent-Admin": "1" };
const load = () => req<Snapshot>("/api/settings", { headers });
const save = async (change: Change) => {
  const snapshot = await postJSON<Snapshot>("/api/settings", change, headers);
  // Native shells can keep the new-session form mounted without a web SSE stream.
  if (Object.keys(change.values).some(k => k.startsWith("reasoning."))) {
    window.dispatchEvent(new Event("lifeagent:reasoning"));
  }
  return snapshot;
};
// Keep edits in this tab while switching workbench pages. The server checks
// permissions on every read and write, even if the UI hasn't refreshed yet.
export function useWorkspaceSettings(active: boolean, local: boolean) {
  const paired = pairedPhone();
  const mobile = isAndroidApp() || isIOSApp() || paired;
  const [manager, setManager] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active || !paired) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const info = await req<{ manage: boolean }>("/api/device/info");
        if (alive) { setManager(info.manage); setFailed(false); }
      } catch { if (alive) setFailed(true); }
      if (alive) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { alive = false; clearTimeout(timer); setManager(undefined); };
  }, [active, paired]);
  const allowed = paired ? !!manager && !failed : local;
  const editor = useConfigEditor({ load, save, active: active && allowed, authorized: !paired || manager !== false });
  return { editor, mobile, paired, allowed, manager, failed };
}

const preferenceLink = "#/settings?section=general";
const agentLink = setupLinks.step("agent");
const sectionLink = (id: string) => "#/settings?section=" + id;

export function SettingsPage({ pages, value, onChange, params, settings, checkingPairing, open }: {
  pages: { key: string; label: string }[];
  value: Preferences;
  onChange: (next: Preferences) => void;
  params: URLSearchParams;
  settings: ReturnType<typeof useWorkspaceSettings>;
  checkingPairing: boolean;
  open: (target: string, replace?: boolean) => void;
}) {
  const pairing = useContext(PairingURL);
  const { editor, mobile, paired, manager, allowed, failed } = settings;
  const section = params.get("section");
  const setup = params.get("setup") || (section === "messages" ? "channels" : "");
  const guide = section !== "pairing" && ["agent","channels","history","phone"].includes(setup) && !(mobile && setup === "phone");
  const preferences = section === "general" || section === "notifications";
  // The old device link opens local phone settings. Keep it separate from the Hub receiver.
  const restart = tr("重启工作台后生效。请先等运行中的任务结束。");
  const nodeHint = editor.snapshot?.fields.some(f => f.group === "node" && f.live)
    ? tr("保存后会调整后台并发数，正在运行的任务继续。新的审批等待时长适用于之后接收的任务。") : restart;
  const groups = [
    { id:"reasoning", title:tr("默认思考等级"), icon:<Gauge/>,
      hint:tr("保存后，选择「跟随默认」的新消息会使用这里的等级。已发送和排队中的消息保持原样。模型不支持时跟随工具默认。T3、TRAE CLI 和原窗口使用各自的设置。"),
      summary:tr("按 AI 工具设置默认等级"), keywords:"模型 推理强度 深度 thinking reasoning effort Codex Claude agy",
      optionLabel: (level: string) => level ? effortName(level) + " (" + level + ")" : tr("跟随工具默认") },
    { id:"device", title:tr("手机消息接收"), icon:<Smartphone/>, hint:tr("此设置只影响 Android 短信和通知。查看会话动态、接收审批提醒无需开启。") + restart,
      summary:tr("接收安卓手机上传的短信和通知"), keywords:"Android 设备上报 采集 接入" },
    { id:"triage", title:tr("消息规则"), icon:<Inbox/>, hint:tr("只影响新收到的消息，已有分类保持不变。"),
      summary:tr("重要联系人、静音会话和未读提醒"), keywords:"分拣 通知 @我 正则" },
    { id:"node", title:tr("任务与审批"), icon:<Clock3/>, hint:nodeHint, summary:tr("并发任务和审批等待时间"), keywords:"后台 并发 上限 超时 node" },
    { id:"team", title:tr("团队协作"), icon:<Users/>, hint:restart, summary:tr("子任务数量和协作轮数"), keywords:"团队任务上限" },
    { id:"assistant", title:tr("小刺跟进"), icon:<Sparkles/>, hint:restart, summary:tr("便签、返工和对话交接"), keywords:"督办 换代" },
  ];
  const group = groups.find(g => (g.id === "device" ? "receiver" : g.id) === section && allowed);
  const phone = mobile && (section === "device" || setup === "phone");
  const paths = !mobile && section === "paths";
  const pairingDetail = section === "pairing";
  const restrictedReasoning = section === "reasoning" && !allowed;
  const detail = pairingDetail || guide || preferences || !!group || phone || paths || restrictedReasoning;
  const [query, setQuery] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const previous = useRef<{ y: number; href: string }>();
  const { agent, channels, agentError, channelError } = useConnectionStatus(setupProbes, !detail);
  const start = pages.find(p => p.key === value.start)?.label;
  const localTitle = mobile ? tr("手机偏好") : tr("本机偏好");
  const connection: SettingLink[] = [];
  if (mobile) connection.push({ title:tr("手机连接"), icon:<Smartphone/>, href:sectionLink("device"),
    hint:!paired ? tr("旧版连接") : failed ? tr("暂时无法检查权限") : manager === undefined ? tr("正在检查…") :
      manager ? tr("已连接 · 可管理工作台") : tr("已连接 · 查看管理权限"), keywords:"配对 二维码 电脑 设备 连接状态 局域网 Tailscale 中继 心跳 检查更新 升级 版本 update upgrade version pairing QR computer device network relay" });
  else if (pairing) connection.push({ title:tr("设备配对"), icon:<QrCode/>, href:pairing,
    hint:tr("配对设备，选择哪个工作台能给本机派任务"), keywords:"切换 Hub 接单来源 本机接任务 来源 task source 扫码 二维码 安卓 android ios node 连接 配对码 中继 权限 局域网 Tailscale 心跳 QR code permissions network relay" });
  else connection.push({ title:tr("连接状态"), icon:<Wifi/>, href:sectionLink("paths"),
    hint:tr("查看工作台的局域网、Tailscale 和公网中继"), keywords:"网络 线路 心跳" });
  connection.push(
    { title:tr("AI 工具与项目"), icon:<Bot/>, href:agentLink, keywords:tr("让 AI 帮我做事 模型 设置工具") + " " + (agent?.tools.map(setupLinks.toolName).join(" ") || ""),
      hint:agentError ? tr("未能检查，点此重试") : !agent ? tr("正在检查…") : agent.state === "ready"
        ? tr("已检测到 {0} 个工具", agent.tools.length) : agent.state === "offline" ? tr("运行工具的电脑已离线") : tr("连接电脑上的 AI 工具") },
    { title:tr("消息渠道"), icon:<MessageSquare/>, href:setupLinks.step("channels"), keywords:"飞书 微信 同步 登录 Feishu WeChat sync login",
      hint:channelError ? tr("未能检查，点此重试") : !channels ? tr("正在检查…") : channels.failed ? channels.failed + " " + tr("个连接异常") :
        channels.login ? tr("{0} 个渠道待登录", channels.login) : channels.connected ? tr("已连接 {0} 个渠道", channels.connected) :
        channels.total ? tr("查看连接和同步状态") : channels.inactive ? tr("未启用，查看渠道和历史") : tr("未配置，查看飞书恢复步骤") },
  );
  const rules: SettingLink[] = [];
  const fields = editor.snapshot?.fields || [];
  const get = (key: string) => fields.find(f => f.key === key)?.value;
  const limit = get("node.max_concurrent");
  const timeout = durationLabel(get("node.approval.timeout") || "");
  const defaults = fields.filter(f => f.group === "reasoning" && f.value);
  const summaries: Record<string, string> = {
    reasoning: defaults.map(f => f.label + " " + effortName(f.value)).join(" · ") || tr("跟随各工具默认"),
    device: get("device.enabled") === "true" ? tr("接收 Android 短信和通知") : tr("不接收 Android 短信和通知"),
    node: limit === "0" ? tr("不限任务数 · 审批限时 {0}", timeout) : tr("同时 {0} 个任务 · 审批限时 {1}", limit, timeout),
    team: tr("每轮最多 {0} 个子任务 · 最多 {1} 轮", get("team.max_subtasks"), get("team.max_rounds")),
  };
  if (allowed) for (const item of groups) {
    const current = fields.filter(f => f.group === item.id);
    if (!current.length) continue;
    rules.push({ ...item, href:sectionLink(item.id === "device" ? "receiver" : item.id), hint:summaries[item.id] || item.summary,
      fields:current.map(f => tr(f.label)), badge:current.some(f => f.key in editor.draft) ? tr("未保存") :
        current.some(f => f.pending && !f.live) ? tr("待重启") : current.some(f => f.pending) ? tr("待应用") : undefined });
  }
  const categories: Category[] = [
    { title:tr("常用设置"), links:[
      { title:localTitle, icon:<Settings2/>, href:preferenceLink, hint:tr("默认打开「{0}」 · 外观与通知", start),
        keywords:"主题 明暗 浅色 深色 浏览器 默认打开页 刷新间隔 配色 theme light dark browser refresh interval colors" },
      ...connection,
    ]},
  ];
  if (rules.length) categories.push({ title:tr("工作台规则"), links:rules });
  categories.push({ title:tr("使用帮助"), compact:true, links:[
    ...(!mobile ? [{ title:tr("手机安装指南"), href:setupLinks.step("phone"), icon:<Smartphone/>, hint:tr("安装、更新与扫码步骤"), keywords:"安卓 Android iPhone iOS 配对 安装 检查更新 升级 版本 在手机上用 install update upgrade version pairing" }] : []),
    { title:tr("查看历史对话"), href:setupLinks.step("history"), icon:<History/>, hint:tr("在电脑上查看 T3 和 TRAE 历史") },
    { title:tr("配置说明"), href:setupLinks.guide, icon:<BookOpen/>, external:true, hint:tr("查看完整使用指南") },
  ]});

  const referrer = document.referrer && new URL(document.referrer);
  const from: string | undefined = typeof history.state?.settingsFrom === "string" ? history.state.settingsFrom : undefined;
  // A guide can be waiting on a probe. Keep its inputs and exact return
  // link mounted while pairing, including any expanded help.
  const heldGuide = pairingDetail && !mobile && (from === agentLink ? "agent"
    : from === setupLinks.step("phone") ? "phone" : undefined);
  const fromPairing = !detail && from === undefined && referrer &&
    referrer.origin === location.origin && referrer.pathname === "/pairing";
  const backLabel = pairingDetail && from?.startsWith("#/settings?") ? tr("返回上一级")
    : pairingDetail && from?.startsWith("#/session?") ? tr("返回会话")
    : detail && (typeof from !== "string" || from.startsWith("#/settings")) ? tr("返回设置")
    : fromPairing ? tr("返回设备配对") : /^#\/new(?:\?|$)/.test(from || "") ? tr("返回新会话") : tr("返回工作台");
  function visit(target: string) {
    previous.current = { y: scroller.current?.scrollTop || 0, href:target };
    open(target);
  }
  // Pasted detail URLs stay inside the app. Inline guides go back to the
  // page that opened them, including an unsent new conversation.
  function back() {
    if ((fromPairing && history.length > 1) || typeof from === "string") history.back();
    else location.replace(detail ? "#/settings" : "#/today");
  }
  useLayoutEffect(() => {
    const container = scroller.current;
    if (!container) return;
    if (detail) {
      container.scrollTop = 0;
      // A focusable region can collapse its static children into one node
      // in Android WebView. Read the heading, then the actual status text.
      const heading = container.querySelector<HTMLElement>("h1, h2");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll:true });
      }
    } else if (previous.current) {
      container.scrollTop = previous.current.y;
      const target = [...container.querySelectorAll("a")].find(a => a.getAttribute("href") === previous.current?.href);
      target?.focus({preventScroll:true});
    }
  }, [detail, section, setup]);

  return <>
    <header className="desk-top settings-heading">
      {detail ? <button className="settings-return" type="button" onClick={back}><ArrowLeft size={19}/>{backLabel}</button>
        : <><button type="button" className="settings-up" onClick={back} aria-label={backLabel} title={backLabel}><ArrowLeft size={20}/></button><h1>{tr("设置")}</h1></>}
      {pairingDetail ? <div className="desk-actions"><LanguageButton/></div> : <DeskActions/>}
    </header>
    <div className="settings-page" ref={scroller} role="region" aria-label={detail ? tr("设置详情") : tr("全部设置")}>
      <div>
        {!detail && <>
          <SettingsDirectory categories={categories} query={query} setQuery={setQuery} open={visit}/>
          {allowed && !editor.snapshot && <p className="settings-state" role={editor.error ? "alert" : "status"}>
            {editor.error ? <>{editor.error} <button onClick={editor.reload}>{tr("重新读取")}</button></> : tr("正在读取工作台规则…")}
          </p>}
        </>}
        {pairingDetail && (mobile || !pairing
          ? <p className="settings-state" role="status">{checkingPairing ? tr("正在检查权限…")
            : tr("请在运行工作台的电脑上，用本机地址打开工作台，点右上角的「设备配对」。")}</p>
          : <PairingSettings href={pairing} node={params.get("node") === "1"} replace={target => open(target, true)}
              downloads={setupLinks.downloads} ios={setupLinks.ios}/>)}
        {(guide || heldGuide) && <div hidden={pairingDetail}>
          <Setup embedded paired={mobile} selected={heldGuide || setup} probes={setupProbes}
            renderTools={(nodes, replace) => <ProjectTools nodes={nodes} replace={replace}/>}
            links={{ ...setupLinks, pair:pairing, phone:pairing }}/>
        </div>}
        {paths && !guide && <HubConnections read={readConnections}/>}
        {!guide && preferences && <section className="settings-detail">
          <h1>{localTitle}</h1>
          <div className="pref-options">
            <div><span>{tr("外观与主题")}</span><AppearancePicker/></div>
            <div><span>{tr("设备通知")}</span>{mobile ? <a href={phoneSettings()}>{tr("在手机设置中管理")}</a> : <PushControl showUnsupported/>}</div>
          </div>
          <PreferenceFields pages={pages} value={value} onChange={onChange} mobile={mobile}/>
        </section>}
        {!guide && !preferences && phone && <section className="setup-check">
          <h2>{tr("已连接电脑工作台")}</h2>
          <PhoneActions/>
          {!phoneMenu() && phoneSettings() && <a className="setup-primary" href={phoneSettings()}>{tr("手机设置")}</a>}
          <p>{tr("在「手机设置」中查看连接状态、管理提醒或重新配对。")}{isIOSApp() ? tr("iOS 只显示已接入的消息，不能采集其他 App 的通知和短信。") : tr("可按需选择上传的通知和短信。")}</p>
          <p>{tr("点「手机设置 → 检查更新」。")}{isIOSApp() ? tr("iOS 0.2.2 起可检查源码版本，通过 Xcode 更新。") : tr("Android 0.4.2 起可在小刺内下载安装包。")}</p>
          <p>{tr("旧版无法检查更新？")}{isIOSApp()
            ? <a href={setupLinks.ios + "#检查更新"} rel="noreferrer">{tr("查看 iOS 更新步骤")}</a>
            : <><a href={setupLinks.downloads} rel="noreferrer">{tr("下载新版覆盖安装")}</a>{tr("，不要先卸载。")}</>}</p>
          {paired && (failed ? <p role="alert">{tr("暂时无法检查管理权限，正在重试。")}</p> :
            manager === undefined ? <p role="status">{tr("正在检查权限…")}</p> : manager ? <p>{tr("这台手机可以管理工作台。请在设置里选择要修改的规则。")}</p> :
            <p>{tr("要在手机上修改工作台规则，请在电脑右上角打开「设备配对」，找到这台手机，点「允许管理」。")}</p>)}
          {!paired && <p>{tr("正在使用旧版连接。请在电脑生成配对码，再从「手机设置」重新配对。")}</p>}
          <a className="setup-primary" href="#/agents">{tr("打开 Agent 工作台")}</a>
        </section>}
        {!guide && restrictedReasoning && <section className="settings-detail">
          <h1>{tr("默认思考等级")}</h1>
          <p role="status">{paired && failed ? tr("暂时无法检查管理权限，正在重试。") :
            paired && manager === undefined ? tr("正在检查管理权限…") :
            paired ? tr("这台手机可以选择会话的思考等级。要更改工作台默认值，请在电脑的「设备配对」中为它开启「允许管理」。") :
              tr("请在运行工作台的电脑上打开设置，或使用已允许管理的手机。")}</p>
        </section>}
        {!guide && !phone && group && <section className="settings-detail">
          <h1>{group.title}</h1>
          {editor.snapshot && !fields.some(f => f.group === group.id)
            ? <p role="status">{tr("这台电脑没有启用此功能。请返回设置，查看可用选项。")}</p>
            : <ConfigForm groups={[{...group, search:query}]} editor={editor}/>}
        </section>}
      </div>
    </div>
  </>;
}
