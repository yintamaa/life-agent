import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Bot, MessageSquare, Smartphone, Terminal, ArrowLeft, CheckCircle2, ListChecks, RefreshCw } from "lucide-react";
import { channelSummary, inspectAgent, inspectChannels, type Device } from "./checks";
import "./style.css";

interface Probes<Computer extends Device = Device> {
  agents: () => Promise<Computer[]>;
  watchAgents?: (read: () => Promise<void>) => () => void;
  recheckAgents?: (current: Computer[]) => Promise<void>;
  channels: () => Promise<{state: string; can_login?: boolean}[]>;
  phone: () => Promise<{ingest: boolean; stream: boolean}>;
}
interface Links {
  downloads?: string;
  ios?: string;
  agent: string; channels: string; phone?: string; personal: string; guide: string; pair?: string; settings: string; step: (id: string) => string; toolName: (id: string) => string; phoneURL?: string;
}

export function StartHere({ links }: {links: Pick<Links, "agent" | "phone" | "personal">}) {
  return <section className="setup-start" aria-label={tr("首次接入")}>
    <h2>{tr("你想先做什么？")}</h2>
    <p>{tr("只想记点事？")}<a href={links.personal}>{tr("直接用待办")}</a></p>
    <div>{([
      [Bot, tr("让 AI 帮我做事"), links.agent],
      [Smartphone, tr("在手机上用"), links.phone],
    ] as const).filter(([, , href]) => !!href).map(([Icon, title, href]) => <a key={title} href={href}>
      <Icon size={18} aria-hidden/>{title}<ArrowRight size={16} aria-hidden/>
    </a>)}</div>
  </section>;
}

function useProbe<T>(run: () => Promise<T>, revision: number, enabled = true, watch?: Probes["watchAgents"]) {
  const [state, set] = useState<{value?: T; error?: string}>({});
  const reads = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    async function read() {
      const current = ++reads.current;
      try {
        const value = await run();
        if (current === reads.current) set({value});
      } catch (error) {
        // Keep the folder dialog and its draft mounted during a temporary disconnect.
        if (current === reads.current) set(old => old.value !== undefined ? old :
          {error: error instanceof Error ? error.message : tr("检查失败，请重试")});
      }
    }
    set({});
    void read();
    const stop = watch?.(read);
    return () => { ++reads.current; stop?.(); };
  }, [run, revision, enabled, watch]);
  return { ...state, replace: (value: T) => { ++reads.current; set({value}); } };
}

export function useConnectionStatus(probes: Pick<Probes, "agents" | "channels" | "watchAgents">, enabled: boolean) {
  const nodes = useProbe(probes.agents, 0, enabled, probes.watchAgents);
  const messages = useProbe(probes.channels, 0, enabled);
  return {
    agent: nodes.value && inspectAgent(nodes.value),
    channels: messages.value && inspectChannels(messages.value),
    agentError: nodes.error, channelError: messages.error,
  };
}

export function Setup<Computer extends Device>({ probes, links, selected, paired = false, embedded = false, renderTools }: {
  paired?: boolean; probes: Probes<Computer>; links: Links; selected?: string | null; embedded?: boolean;
  renderTools?: (devices: Computer[], replace: (next: Computer[]) => void) => ReactNode;
}) {
  const [revision, refresh] = useState(0);
  const nodes = useProbe(probes.agents, revision, !selected || selected === "agent", probes.watchAgents);
  const messages = useProbe(probes.channels, revision, !selected || selected === "channels");
  const device = useProbe(probes.phone, revision, selected === "phone" && !paired);
  const agent = nodes.value && inspectAgent(nodes.value);
  const channels = messages.value && inspectChannels(messages.value);
  const [copied, setCopied] = useState("");
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  async function recheck() {
    if (checking) return;
    setChecking(true);
    setCheckError("");
    try {
      if (selected === "agent" && nodes.value) await probes.recheckAgents?.(nodes.value);
      refresh(n => n + 1);
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : tr("检测失败，请重试"));
    } finally {
      setChecking(false);
    }
  }
  const tools = agent?.tools.map(links.toolName).join("、");
  const choices = [
    ["agent", Bot, tr("AI 工具与项目"), tools ? tr("已检测到 ·") + " " + tools : tr("用电脑上的 AI 读项目、写代码")],
    ["channels", MessageSquare, tr("消息渠道"), channels?.failed ? channels.failed + " " + tr("个连接需要处理") : channels?.connected ? channels.connected + " " + tr("个已连接") : tr("检查已有连接和同步状态")],
    ["phone", Smartphone, tr("手机安装指南"), tr("连接手机，查看进度、处理审批")],
    ["history", Terminal, tr("查看历史对话"), tr("在电脑上只读查看 T3 和 TRAE 历史")],
  ] as const;
  const available = choices.filter(([id]) => !paired || id !== "phone");
  const current = available.find(([id]) => id === selected);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(tr("已复制")); }
    catch { setCopied(tr("请手动选择并复制上方内容")); }
  };
  // The viewer may be on a phone or a different machine. Both sets of
  // commands remain available regardless of the initial expanded section.
  const windows = typeof navigator !== "undefined" && /^Win/.test(navigator.platform);
  const command = tr("./bin/lifeagent -open -agent codex -project \"/项目根目录\"");
  return <section className="setup-check" aria-label={tr("使用指南")}>
    {!current ? <>
      <h2>{tr("你想做什么？")}</h2>
      {available.map(([id, Icon, title, desc]) => <a className="setup-row" key={id} href={links.step(id)}>
        <Icon size={20}/><span>{title}<small>{desc}</small></span><ArrowRight size={16}/>
      </a>)}
      <a className="setup-row" href={links.personal}><ListChecks size={20}/><span>{tr("记一条待办")}<small>{tr("不用连接任何工具")}</small></span><ArrowRight size={16}/></a>
    </> : <>
      <header>{embedded ? <h2>{current[2]}</h2> : <a href={links.settings}><ArrowLeft size={16}/>{tr("返回设置")}</a>}
        {selected !== "history" && <button type="button" disabled={checking} onClick={recheck}><RefreshCw size={15}/>{checking ? tr("正在检查…") : tr("重新检查")}</button>}</header>
      {selected === "agent" && checkError && <p role="alert">{checkError}</p>}
      {!embedded && <h2>{current[2]}</h2>}
      {selected === "agent" && (nodes.error ? <p role="alert">{tr("没能检查电脑连接。请确认工作台仍在运行，再点「重新检查」。")}</p>
        : !agent ? <p role="status">{tr("正在检查可用的工具…")}</p>
        : agent.state === "ready" ? <>
          <p className="setup-success" role="status"><CheckCircle2 size={18}/>{tr("已检测到")} {tools}</p>
          <p>{tr("已通过初步检查。选择工具后，发送第一条消息确认模型可以回复。")}</p>
          <div className="setup-tools">{agent.tools.map(tool =>
            <a key={tool} href={links.agent+"?tool="+encodeURIComponent(tool)}>{links.toolName(tool)} <ArrowRight size={15}/></a>
          )}</div>
          <blockquote>{tr("这个项目怎么启动？请先读说明，别改文件。")}</blockquote>
          <a className="setup-primary" href={links.agent}>{tr("去新建会话")} <ArrowRight size={17}/></a>
          {agent.tools.includes("t3") && <p>{tr("T3 Code 仅检查了命令和会话参数。请在电脑上启动 T3 服务并确认模型可用。")}</p>}
        </> : <>
          {nodes.value?.some(n => n.online && n.project_access === "ready") ? <>
            <p>{tr("在新建会话里选电脑、添加工作区，再选择运行工具。")}</p>
            <a className="setup-primary" href={links.agent}>{tr("去新建会话")} <ArrowRight size={17}/></a>
          </> : paired ? <>
            <p role="status">{agent.state === "offline" ? tr("运行 AI 的电脑已离线。请检查电脑是否开机，Node 是否连接了这个工作台。") :
              tr("已经连上工作台。请在电脑上打开「设置 → AI 工具与项目」，选择工具和项目。")}</p>
            <p>{tr("在电脑上添加工作区后，点「重新检查」即可，无需重新配对。")}</p>
          </> : agent.state === "workspace" && nodes.value?.some(n => n.online && n.workspace_access) ? <>
            <p>{tr("先在这里添加可信的项目文件夹，再选择要启用的工具。")}</p>
          </> : agent.state === "empty" || agent.state === "workspace" ? <>
            <p>{tr("先在电脑上选一个项目，AI 才知道要处理哪些文件。")}</p>
            <p>{tr("使用 Windows 解压包时，请在运行小刺的电脑上打开工作台，点「添加工作区」。找不到入口时，先检查启动窗口里的本机地址。")}</p>
            <a href={links.guide} target="_blank" rel="noreferrer">{tr("查看电脑设置步骤 ↗")}</a>
            <details><summary>{tr("用新版 Mac 测试包？")}</summary>
              <ol><li>{tr("在 Mac 上安装并登录一个 AI 工具，例如")} <a href="https://developers.openai.com/codex/cli/" target="_blank" rel="noreferrer">{tr("Codex 命令行版")}</a>。</li>
                <li>{tr("打开解压后的文件夹，双击")} <strong>连接项目.command</strong>。</li>
                <li>{tr("选刚才登录的工具，再选允许它访问的项目文件夹。需要是已有提交的 Git 项目。")}</li></ol>
              <p>{tr("浏览器会另开一个工作台。去新窗口点「新建会话」。原来的消息和待办仍留在这里。")}</p>
              <details><summary>{tr("找不到「连接项目.command」？")}</summary>
                <p>{tr("旧包需要更新。使用最新版源码时，在小刺源码根目录打开终端，把下面的路径换成你的项目路径后运行。")}</p>
                <code>{command}</code><button onClick={() => copy(command)}>{tr("复制命令")}</button>
                <p>{tr("此方法适用于未改过默认配置的工作台。")}</p>
              </details>
            </details>
          </> : <>
            <p role="status">{{offline:tr("电脑已离线。请检查工作台是否在运行，以及 Node 当前连接的 Hub。"),runtime:tr("工作区已连接。点下方的工具查看原因，安装或登录后点「重新检查」。若显示「可启用」，请确认在此项目启用。")}[agent.state]}</p>
            {agent.state !== "offline" && <a href={links.guide} target="_blank" rel="noreferrer">{tr("查看电脑设置步骤 ↗")}</a>}
          </>}
          {!paired && links.pair && <a href={links.pair}>{tr("用另一台电脑运行 AI →")}</a>}
          <p>{tr("还没准备好项目？")}<a href={links.personal}>{tr("先记一条待办")}</a></p>
        </>)}
      {selected === "agent" && nodes.value && renderTools?.(nodes.value, nodes.replace)}
      {selected === "channels" && <>
        <p role="status">{messages.error ? tr("暂时无法检查连接，请稍后重试。") : !channels ? tr("正在检查消息连接…") : channelSummary(channels, tr)}</p>
        <a className="setup-primary" href={links.channels}>{tr("渠道管理")} <ArrowRight size={16}/></a>
      </>}
      {selected === "history" && <>
      <p>{tr("只想查看已有对话？在保存历史的电脑上，从小刺的解压目录或源码根目录运行命令。历史不会上传到 Hub，也不能在这里接管对话。")}</p>
      <p><strong>T3 Code</strong> {tr("· 将路径换成在 T3 登记的项目根目录。若数据库正在写入，请使用已有的官方 JSON 导出。")}</p>
      <p>{tr("在命令末尾加")} <code>{tr("--thread 线程ID")}</code> {tr("查看最近消息。")}</p>
      <p><strong>TRAE CLI</strong> {tr("· 先检查安装。编辑器启动器和独立 CLI 是两种工具。")}</p>
      <p>{tr("安装 Python 3.11+ 后，可试读本机离线副本。把")} <code>list</code> {tr("换为")} <code>{tr("show 会话ID")}</code> {tr("查看详情。")}</p>
      <details open={windows}><summary>Windows · PowerShell</summary>
        <code>{tr(".\\bin\\lifeagent.exe t3 --project \"$HOME\\项目根目录\"")}</code>
        <code>.\bin\lifeagent.exe trae doctor</code>
        <code>{tr(".\\bin\\lifeagent.exe trae --root \"$HOME\\离线副本目录\" list")}</code>
      </details>
      <details open={!windows}><summary>macOS / Linux</summary>
        <code>{tr("./bin/lifeagent t3 --project \"/项目根目录\"")}</code>
        <code>./bin/lifeagent trae doctor</code>
        <code>{tr("./bin/lifeagent trae --root \"/离线副本目录\" list")}</code>
      </details>
      </>}
      {selected === "phone" && <>
        <p>{tr("手机会自动尝试局域网、Tailscale 和已配置的公网中继。")}</p>
        <ol>
          <li>{links.downloads && <a href={links.downloads} target="_blank" rel="noreferrer">{tr("下载 Android App ↗")}</a>}{tr("（Android 8.0 及以上）。")}
            {links.ios && <>{tr("iPhone 请按")}<a href={links.ios} target="_blank" rel="noreferrer">{tr("iOS 构建指南 ↗")}</a>{tr("从 Xcode 安装（iOS 16 及以上）。")}</>}</li>
          <li>{tr("同一 Tailscale 账号下，在手机选中自己的电脑，点「确认连接」。无需回到电脑。")}</li>
          <li>{tr("同一 Wi-Fi 下，也可以在电脑生成配对码，用手机扫码或输入 12 位配对码。")}</li>
          <li>{tr("要通过中继连接，在电脑选「跨网连接」。中继可用后生成邀请，手机扫码或粘贴完整邀请。两端使用同一默认中继时，也可只输 9 位匹配码。")}</li>
          <li>{tr("如果手机显示 8 位数字，在电脑输入并点「允许配对」。进入工作台后可在「手机设置 → 连接状态」检测线路。")}</li>
        </ol>
        {links.phone ? <a className="setup-primary" href={links.phone}>{tr("打开设备配对")}</a>
          : <p>{tr("请在运行工作台的电脑上，用本机地址打开工作台，点右上角的「设备配对」。")}</p>}
        <details><summary>{tr("已安装，如何更新？")}</summary>
          <p>{tr("未配对时在 App 欢迎页点「检查更新」，已配对时从「更多 → 手机设置」进入。")}</p>
          <p>{tr("Android 0.4.2 起可在小刺中下载，最后由系统确认安装。0.6.3 及更早版本若无法检查更新，请从上方下载页获取新版，直接覆盖安装，不要先卸载。")}</p>
          <p>{tr("iOS 0.2.2 起可检查源码版本，更新仍需在 Mac 上用原签名和应用标识从 Xcode 安装。")}</p>
        </details>
        <details><summary>{tr("手机浏览器和通知")}</summary>
          {links.phoneURL ? <><p>{tr("浏览器访问已授权的工作台")}</p><code>{links.phoneURL}</code><button onClick={() => copy(links.phoneURL!)}>{tr("复制地址")}</button></> :
           <a target="_blank" rel="noreferrer" href={links.guide + "#多端访问"}>{tr("手机浏览器访问指南 ↗")}</a>}
          <p>{device.error ? tr("暂时无法检查通知设置。") : device.value ? (device.value.stream ? tr("工作台已开启通知服务，还要在手机上允许通知。") : tr("工作台的通知服务还未开启。")) : tr("正在检查通知设置…")}</p>
        </details>
      </>}
      {copied && <p role="status">{copied}</p>}
    </>}
  </section>;
}
