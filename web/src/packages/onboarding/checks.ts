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
