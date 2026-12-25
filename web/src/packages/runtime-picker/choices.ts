export type Runtime = {
  name: string;
  version?: string;
  error?: string;
  workspaces?: string[];
  main_turns?: boolean;
};

export type Tool = {
  name: string;
  state: "detected" | "disabled" | "missing" | "wrong_cli";
  keys?: Record<string, string>;
};

export type ToolTarget = {
  node: string;
  workspace: string;
  local?: boolean;
  choose_tool?: boolean;
  project_tools?: boolean;
  runtimes?: Runtime[] | null;
  tools?: Tool[] | null;
};

export type ToolChange = Pick<ToolTarget, "node" | "workspace"> & {
  runtime: string;
  action: "enable" | "disable" | "refresh";
  key?: string;
};

export function inProject(runtime: Runtime, workspace: string) {
  return !runtime.workspaces?.length || runtime.workspaces.includes(workspace);
}

export function runtimeRows(target: ToolTarget, allowed?: string[]) {
  const { workspace, runtimes, tools } = target;
  const names = new Set([...(allowed ?? []), ...(runtimes ?? []).map(item => item.name), ...(tools ?? []).map(item => item.name)]);
  return [...names].map(name => {
    const runtime = runtimes?.find(item => item.name === name && inProject(item, workspace));
    const tool = tools?.find(item => item.name === name);
    const available = !!workspace && !runtime?.error && (allowed ? allowed.includes(name) : !!runtime);
    const key = tool?.keys?.[workspace];
    const granted = !!runtime?.workspaces?.length;
    const state = runtime?.error ? "failed" : available ? "ready" : runtime && workspace ? "unsupported" :
      tool?.state ?? "detected";
    const detail = {
      failed: "检测失败", ready: granted ? "本项目已启用" : "已启用", unsupported: "当前入口不可用",
      detected: !workspace ? "已发现" : !(target.local || target.choose_tool) ? "请在电脑启用" : key ? "可启用" : "请检查项目目录",
      missing: "未找到命令", wrong_cli: "命令不匹配", disabled: "配置已关闭",
    }[state];
    const selectable = !!target.choose_tool && !!workspace && !!key && state === "detected";
    return { name, state, detail, available, selectable, granted, key, version: runtime?.version, error: runtime?.error };
  });
}
