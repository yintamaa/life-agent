import { useEffect, useState } from "react";
import { ArrowRight, Bot, MessageSquare, Smartphone, Terminal, ArrowLeft, CheckCircle2, ListChecks, RefreshCw } from "lucide-react";
import { inspectAgent, inspectChannels, type Device } from "./checks";
import "./style.css";

interface Probes {
  agents: () => Promise<Device[]>;
  channels: () => Promise<{state: string}[]>;
  phone: () => Promise<{ingest: boolean; stream: boolean}>;
}
interface Links {
  downloads?: string;
  agent: string; channels: string; phone: string; personal: string; guide: string; pair: string; settings: string; step: (id: string) => string; toolName: (id: string) => string; phoneURL?: string;
}

export function StartHere({ links }: {links: Pick<Links, "agent" | "channels" | "phone" | "personal">}) {
  return <section className="setup-start" aria-label="首次接入">
    <h2>你想先做什么？</h2>
    <p>只想记点事？<a href={links.personal}>直接用待办</a></p>
    <div>{([
      [Bot, "让 AI 帮我做事", links.agent],
      [MessageSquare, "把消息收进来", links.channels],
      [Smartphone, "在手机上用", links.phone],
    ] as const).map(([Icon, title, href]) => <a key={title} href={href}>
      <Icon size={18} aria-hidden/>{title}<ArrowRight size={16} aria-hidden/>
    </a>)}</div>
  </section>;
}

function useProbe<T>(run: () => Promise<T>, revision: number) {
  const [state, set] = useState<{value?: T; error?: string}>({});
  useEffect(() => {
    let active = true;
    set({});
    run().then(value => { if (active) set({value}); }, error => {
      if (active) set({error: error instanceof Error ? error.message : "检查失败，请重试"});
    });
    return () => { active = false; };
  }, [run, revision]);
  return state;
}

export function Setup({ probes, links, selected }: {probes: Probes; links: Links; selected?: string | null}) {
  const [revision, refresh] = useState(0);
  const nodes = useProbe(probes.agents, revision);
  const messages = useProbe(probes.channels, revision);
  const device = useProbe(probes.phone, revision);
  const agent = nodes.value && inspectAgent(nodes.value);
  const channels = messages.value && inspectChannels(messages.value);
  const [copied, setCopied] = useState("");
  const tools = agent?.tools.map(links.toolName).join("、");
  const choices = [
    ["agent", Bot, "让 AI 帮我做事", tools ? "已检测到 · " + tools : "用电脑上的 AI 读项目、写代码"],
    ["channels", MessageSquare, "把消息收进来", channels?.failed ? channels.failed + " 个连接需要处理" : channels?.connected ? channels.connected + " 个已连接" : "在这里查看不同应用的消息"],
    ["phone", Smartphone, "在手机上用", "出门也能查看进度、处理审批"],
    ["history", Terminal, "查看以前的 AI 对话", "在本机只读查看 T3 和 TRAE 历史"],
  ] as const;
  const current = choices.find(([id]) => id === selected);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied("已复制"); }
    catch { setCopied("请手动选择并复制上方内容"); }
  };
  const command = './bin/lifeagent -open -agent codex -project "/项目根目录"';
  return <section className="setup-check" aria-label="使用指南">
    {!current ? <>
      <h2>你想做什么？</h2>
      {choices.map(([id, Icon, title, desc]) => <a className="setup-row" key={id} href={links.step(id)}>
        <Icon size={20}/><span>{title}<small>{desc}</small></span><ArrowRight size={16}/>
      </a>)}
      <a className="setup-row" href={links.personal}><ListChecks size={20}/><span>记一条待办<small>不用连接任何工具</small></span><ArrowRight size={16}/></a>
    </> : <>
      <header><a href={links.settings}><ArrowLeft size={16}/>返回设置</a>
        {selected !== "history" && <button type="button" onClick={() => refresh(n => n+1)}><RefreshCw size={15}/>重新检查</button>}</header>
      <h2>{current[2]}</h2>
      {selected === "agent" && (nodes.error ? <p role="alert">没能检查电脑连接。请确认工作台仍在运行，再点「重新检查」。</p>
        : !agent ? <p role="status">正在检查可用的工具…</p>
        : agent.state === "ready" ? <>
          <p className="setup-success" role="status"><CheckCircle2 size={18}/>已检测到 {tools}</p>
          <p>选择工具，再输入你想让 AI 做的事。检测到程序不代表账号已登录。</p>
          <div className="setup-tools">{agent.tools.map(tool =>
            <a key={tool} href={links.agent+"?tool="+encodeURIComponent(tool)}>{links.toolName(tool)} <ArrowRight size={15}/></a>
          )}</div>
          <blockquote>这个项目怎么启动？请先读说明，别改文件。</blockquote>
          <a className="setup-primary" href={links.agent}>去新建会话 <ArrowRight size={17}/></a>
          <p>第一次使用时，如果提示登录，请到运行工具的电脑上登录。</p>
        </> : <>
          {agent.state === "empty" ? <>
            <p>先在电脑上选一个项目，AI 才知道要处理哪些文件。</p>
            <h3>用新版 Mac 测试包？</h3>
            <ol><li>在 Mac 上安装并登录一个 AI 工具，例如 <a href="https://developers.openai.com/codex/cli/" target="_blank" rel="noreferrer">Codex 命令行版</a>。</li>
              <li>打开解压后的文件夹，双击 <strong>连接项目.command</strong>。</li>
              <li>选刚才登录的工具，再选允许它访问的项目文件夹。需要是已有提交的 Git 项目。</li></ol>
            <p>浏览器会另开一个工作台。去新窗口点「新建会话」。原来的消息和待办仍留在这里。</p>
            <details><summary>找不到「连接项目.command」？</summary>
              <p>旧包需要更新。使用最新版源码时，在 life-agent 目录打开终端，把下面的路径换成你的项目路径后运行。</p>
              <code>{command}</code><button onClick={() => copy(command)}>复制命令</button>
              <p>此方法适用于未改过默认配置的工作台。</p>
            </details>
          </> : <>
            <p role="status">{{offline:"电脑已离线。请在原来的电脑上重新启动工作台，回来点「重新检查」。",workspace:"电脑已连接，还没选项目。请在电脑上指定允许 AI 访问的文件夹。",runtime:"项目已找到，但电脑上没有可用的 AI 工具。请确认已安装并启用了至少一个工具。"}[agent.state]}</p>
            {agent.state !== "offline" && <a href={links.guide} target="_blank" rel="noreferrer">查看电脑设置步骤 ↗</a>}
          </>}
          <a href={links.pair}>用另一台电脑运行 AI →</a>
          <p>还没准备好项目？<a href={links.personal}>先记一条待办</a></p>
        </>)}
      {selected === "channels" && <>
        <p role="status">{messages.error ? "暂时无法检查连接，请稍后重试。" : !channels ? "正在检查消息连接…" : channels.failed ? "有 " + channels.failed + " 个连接异常，请在渠道列表中查看原因。" : channels.connected ? "已连接 " + channels.connected + " 个渠道。打开消息页就能查看收到的消息。" : channels.total ? "正在连接，稍后点「重新检查」。" : "还没有收到其他应用的消息。先选一个常用应用，按提示登录或授权。"}</p>
        <a className="setup-primary" href={links.channels}>{channels?.total ? "管理消息渠道" : "选择消息来源"} <ArrowRight size={16}/></a>
      </>}
      {selected === "history" && <>
      <p>只想查看已有对话？在保存历史的电脑上，从项目根目录运行以下命令。历史不会上传到 Hub，也不能在这里接管对话。</p>
      <p><strong>T3 Code</strong> · 将路径换成在 T3 登记的项目根目录。若数据库正在写入，请使用已有的官方 JSON 导出。</p>
      <code>./bin/lifeagent t3 --project "/项目根目录"</code>
      <p>在命令末尾加 <code>--thread 线程ID</code> 查看最近消息。</p>
      <p><strong>TRAE CLI</strong> · 先检查安装。编辑器启动器和独立 CLI 是两种工具。</p>
      <code>./bin/lifeagent trae doctor</code>
      <p>在 macOS 或 Linux 安装 Python 3.11+ 后，可试读离线副本。把 <code>list</code> 换为 <code>show 会话ID</code> 查看详情。</p>
      <code>./bin/lifeagent trae --root "/离线副本目录" list</code>
      </>}
      {selected === "phone" && <>
        <p>手机浏览器就能用，不必先装 App。</p>
        {links.phoneURL ? <><p>用手机打开这个地址，按提示登录。</p><code>{links.phoneURL}</code><button onClick={() => copy(links.phoneURL!)}>复制地址</button></> :
          <><p>当前网址不能直接用来连接手机。需要一个手机能安全访问的工作台网址，以 https 开头。</p>
          <a className="setup-primary" target="_blank" rel="noreferrer" href={links.guide + "#多端访问"}>怎么获取手机访问地址 ↗</a></>}
        <p>打开后看到同一份待办，就连上了。iPhone 可在 Safari 的分享菜单里选「添加到主屏幕」。</p>
        {links.downloads && <p><a href={links.downloads} target="_blank" rel="noreferrer">下载 Android App ↗</a> · 用手机相机扫码下载，或在手机上直接打开。</p>}
        <a href={links.phone} target="_blank" rel="noreferrer">生成工作台连接码 ↗</a>
        <details><summary>连接和通知设置</summary>
          <p>Android 8 及以上可安装 APK。用 App 扫描连接码，核对地址后保存。</p>
          <p>{device.error ? "暂时无法检查通知设置。" : device.value ? (device.value.stream ? "工作台已开启通知服务，还要在手机上允许通知。" : "工作台的通知服务还未开启。") : "正在检查通知设置…"}</p>
        </details>
      </>}
      {copied && <p role="status">{copied}</p>}
    </>}
  </section>;
}
