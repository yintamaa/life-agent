export interface Device {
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

export function inspectChannels(sources: readonly { state: string }[]) {
  const active = sources.filter(s => s.state !== "disabled");
  return { connected: active.filter(s => s.state === "ok").length,
    failed: active.filter(s => s.state === "error").length, total: active.length };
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
