import { useEffect, useState } from "react";
import { ArrowUpRight, Bot, MessageSquare, Smartphone, Terminal } from "lucide-react";
import { inspectAgent, inspectChannels, type Device } from "./checks";
import "./style.css";

interface Probes {
  agents: () => Promise<Device[]>;
  channels: () => Promise<{state: string}[]>;
  phone: () => Promise<{ingest: boolean; stream: boolean}>;
}
interface Links {
  agent: string; channels: string; phone: string; personal: string; guide: string; releases: string; pair: string;
}

export function StartHere({ links }: {links: Pick<Links, "agent" | "channels" | "phone" | "personal">}) {
  return <section className="setup-start" aria-label="首次接入">
    <h2>先连接一个工具</h2>
    <p>选一种方式开始。只想记点事？<a href={links.personal}>直接用待办</a></p>
    <div>{([
      [Bot, "接入电脑上的 Agent", links.agent],
      [MessageSquare, "接收消息", links.channels],
      [Smartphone, "连接手机", links.phone],
    ] as const).map(([Icon, title, href]) => <a key={title} href={href}>
      <Icon size={18} aria-hidden/>{title}<ArrowUpRight size={16} aria-hidden/>
    </a>)}</div>
  </section>;
}

const hints = {
  empty: "没有执行节点。可在这台电脑启用，也可配对另一台电脑。",
  offline: "节点离线。请先在执行电脑启动节点，再重新检查。",
  workspace: "节点在线，但没有工作目录。请配置你允许 Agent 访问的项目。",
  runtime: "工作目录已配置。请安装并启用至少一个命令行工具，检查服务能否找到它。",
  ready: "工作区和命令行工具已就绪。首次使用仍需在执行电脑完成工具登录。",
};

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
  const ready = agent?.state === "ready";
  return <section className="setup-check" aria-label="接入指南">
    <header><h2>接入指南</h2><button type="button" onClick={() => refresh(n => n+1)}>重新检查</button></header>
    <details open={selected === "agent"}>
      <summary><Bot size={18}/>电脑与 Agent<span>{nodes.error ? "检查失败" : !agent ? "检查中" : ready ? agent.tools.join(" · ") : "待连接"}</span></summary>
      <p role="status">{nodes.error || (agent && hints[agent.state])}</p>
      {ready ? <><p>试试输入「读一下这个项目的 README，概括怎么启动，不要改文件」。确认工作区和模型后再发送。</p>
        <a href={links.agent}>新建会话 →</a></> :
        <ol><li>在执行电脑安装并登录 Codex、Claude Code 或 Antigravity CLI。</li>
        <li>默认配置未改过时，无需编辑 YAML。等任务结束，在原终端按 Ctrl+C 停止原工作台。在安装目录运行下方命令，换成可信且已有提交的 Git 根目录。工具可换成 <code>claude</code> 或 <code>agy</code>。<br/>
          <code>./bin/lifeagent -open -agent codex -project "/项目根目录"</code><br/>
          每个项目和工具组合使用独立数据。重复命令继续，停止后用原启动方式返回原工作台。</li>
        <li>仅已有自定义配置时，按手工方式接入。在 Hub 的 <code>config.yaml</code> 将 <code>node.enabled</code> 设为 <code>true</code>。只启用需要的工具，将 <code>node.workspaces</code> 中的路径改为本机可信 Git 项目。不要填整个用户目录。
        只想新建任务？将 <code>node.outside.disabled</code> 设为 <code>true</code>，避免扫描其他会话。
        等现有任务结束，重启 Hub，再点「重新检查」。</li></ol>}
      <a href={links.pair}>配对其他电脑</a>
    </details>
    <details open={selected === "channels"}>
      <summary><MessageSquare size={18}/>消息渠道<span>{messages.error ? "检查失败" : !channels ? "检查中" : channels.failed ? channels.failed + " 个异常" : channels.connected ? channels.connected + " 个已连接" : channels.total ? "连接中" : "未接入"}</span></summary>
      <p>{messages.error || "从一个常用渠道开始。在接入页选择渠道，按提示完成授权或配置。收到第一条真实消息后，可从原会话创建待办。"}</p>
      <a href={links.channels}>查看渠道与连接状态 →</a>
    </details>
    <details open={selected === "history"}>
      <summary><Terminal size={18}/>T3 Code 与 TRAE CLI<span>本机只读</span></summary>
      <p>只想查看已有对话？在保存历史的电脑上，从项目根目录运行以下命令。历史不会上传到 Hub，也不能在这里接管对话。</p>
      <p><strong>T3 Code</strong> · 将路径换成在 T3 登记的项目根目录。若数据库正在写入，请使用已有的官方 JSON 导出。</p>
      <code>./bin/lifeagent t3 --project "/项目根目录"</code>
      <p>在命令末尾加 <code>--thread 线程ID</code> 查看最近消息。</p>
      <p><strong>TRAE CLI</strong> · 先检查安装。编辑器启动器和独立 CLI 是两种工具。</p>
      <code>./bin/lifeagent trae doctor</code>
      <p>在 macOS 或 Linux 安装 Python 3.11+ 后，可试读离线副本。把 <code>list</code> 换为 <code>show 会话ID</code> 查看详情。</p>
      <code>./bin/lifeagent trae --root "/离线副本目录" list</code>
    </details>
    <details open={selected === "phone"}>
      <summary><Smartphone size={18}/>手机与通知<span>{device.error ? "检查失败" : !device.value ? "检查中" : device.value.ingest ? "已开放上报" : "未开放上报"}</span></summary>
      <p>{device.error || (device.value && ("Hub 通知通道" + (device.value.stream ? "已开启" : "未开启") + "。手机是否在线请在 App 内确认。"))}</p>
      <p>手机浏览器可打开已授权的 Hub HTTPS 地址。手机上的 127.0.0.1 指向手机自己。iPhone 可从 Safari 分享菜单添加到主屏幕。</p>
      <p>Android 8.0 及以上可安装 APK，首次打开填写 Hub 地址并保存连接。若需要设备上报，在 Hub 开启 <code>device.enabled</code> 并重启。短信、联系人和通知使用权按需授权。</p>
      <a href={links.phone} target="_blank" rel="noreferrer">Android 安装与连接</a>
      <a href={links.releases} target="_blank" rel="noreferrer">查看发布版本</a>
    </details>
    <a href={links.guide} target="_blank" rel="noreferrer">完整配置说明 ↗</a>
  </section>;
}
