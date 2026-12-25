export interface Device {
  workspace_access?: string;
  project_access?: string;
  online: boolean;
  info?: { workspaces?: { name: string }[]; runtimes?: { name: string; error?: string; workspaces?: string[] }[] };
}

export function inspectAgent(nodes: readonly Device[]) {
  const online = nodes.filter(n => n.online);
  if (!online.length) return { state: nodes.length ? "offline" : "empty", tools: [] } as const;
  const configured = online.filter(n => n.info?.workspaces?.length);
  if (!configured.length) return { state: "workspace", tools: [] } as const;
  const tools = [...new Set(configured.flatMap(n => (n.info?.runtimes ?? []).filter(t =>
    !t.error && (!t.workspaces?.length || n.info?.workspaces?.some(project => t.workspaces!.includes(project.name)))).map(t => t.name)))];
  return { state: tools.length ? "ready" : "runtime", tools } as const;
}

export function inspectChannels(sources: readonly { state: string; can_login?: boolean }[]) {
  const active = sources.filter(s => s.state !== "disabled");
  return { connected: active.filter(s => s.state === "ok" && !s.can_login).length,
    failed: active.filter(s => s.state === "error" && !s.can_login).length,
    login: active.filter(s => s.can_login).length,
    inactive: sources.length - active.length, total: active.length };
}

type Translate = (text: string, count?: number) => string;
const original: Translate = (text, count) => text.replace("{0}", String(count ?? ""));

export function channelSummary(channels: ReturnType<typeof inspectChannels>, translate: Translate = original) {
  if (channels.failed) return translate("{0} 个渠道异常，请在「渠道管理」查看原因。", channels.failed);
  if (channels.login) return translate("{0} 个渠道待登录，请在「渠道管理」确认。", channels.login);
  if (channels.connected) return translate("已连接 {0} 个渠道。打开消息页就能查看收到的消息。", channels.connected);
  if (channels.total) return translate("正在等待连接或首次上报，稍后点「重新检查」。");
  if (channels.inactive) return translate("当前没有启用的渠道。已停用的连接和本地历史可在「渠道管理」查看。");
  return translate("当前工作台尚未配置消息渠道。以前用过飞书？在「渠道管理」查看恢复步骤。");
}

// A list refresh cannot create a missing workspace or reconnect an offline computer.
export function workspaceNotice(nodes: readonly Device[]) {
  switch (inspectAgent(nodes).state) {
    case "empty": return { label: "未连接电脑", hint: "还没有执行任务的电脑，请先连接电脑和项目。" };
    case "offline": return { label: "电脑离线", hint: "运行工具的电脑已离线。请在电脑上启动工作台，再刷新列表。" };
    case "workspace": return { label: "未添加项目", hint: "电脑已连接，请先添加工作区。" };
    case "runtime": return { label: "选择工作区", hint: "工作区已连接。打开「管理工具」查看检测结果或启用工具。" };
    case "ready": return { label: "选择工作区", hint: "请选择此工作区可用的运行工具。" };
  }
}
