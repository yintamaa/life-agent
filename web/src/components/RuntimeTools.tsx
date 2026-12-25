import { tr } from "@life-agent/language/locale";
import { api, folderActions } from "../api";
import { useState } from "react";
import { WorkspaceSetup } from "../packages/workspace-picker";
import { RUNTIME_LABEL } from "../lib/task";
import { ActionDialog } from "../packages/controls";
import { ChoiceMenu } from "../packages/model-picker";
import { RuntimePicker, type RuntimePickerProps } from "../packages/runtime-picker";
import type { NodeInfo, NodeStatus } from "../types";

function guidance(name: string) {
  if (name === "traecli") return <p>{tr("请安装")}<a target="_blank" rel="noreferrer"
    href="https://docs.trae.cn/cli_get-started-with-trae-cli-2?lang=zh">{tr("公网独立版 TRAE CLI")}</a>{tr("，核对命令来源后在电脑运行")} <code>traecli login</code>{tr("。任务沿用这台电脑上 TRAE CLI 的权限。")}</p>;
  if (name === "t3") return <p>{tr("请在执行电脑安装 T3 Code，确认")} <code>t3</code> {tr("在 PATH 中，启动服务并设置可用模型。\n    首次发送会登记项目，沿用 T3 的权限，可能访问项目外的文件。停止等待后请到 T3 确认执行状态。")}</p>;
  return <p>{tr("请在执行电脑安装并登录")} {RUNTIME_LABEL[name] ?? name}{tr("，确认命令在 PATH 中。\n    任务沿用执行电脑上工具的权限设置，可能访问项目外的文件。")}{name === "agy" && tr("普通任务不转发逐步审批。")}</p>;
}

export function RuntimeTools({ onUpdate, ...props }: Omit<RuntimePickerProps, "change" | "nameOf" | "guidance" | "Menu" | "Dialog"> & {
  onUpdate: (info: NodeInfo) => void;
}) {
  return <RuntimePicker {...props} Menu={ChoiceMenu} Dialog={ActionDialog} change={async change => onUpdate(await api.changeTool(change))}
    nameOf={name => RUNTIME_LABEL[name] ?? name} guidance={guidance}/>;
}

export function toolTarget(status: NodeStatus, workspace: string) {
  return { node: status.name, workspace, local: status.local, project_tools: status.project_tools, choose_tool: status.project_access === "ready", runtimes: status.info?.runtimes, tools: status.info?.tools };
}

export function ProjectTools({ nodes, replace }: {nodes: NodeStatus[]; replace: (next: NodeStatus[]) => void}) {
  const [open, show] = useState(false);
  const update = (info: NodeInfo) => replace(nodes.map(node => node.name === info.name ? {...node, info} : node));
  const computer = nodes.find(node => node.online && node.workspace_access);
  return <>
    {nodes.some(n => n.online && (n.project_access || n.workspace_access)) &&
      <button type="button" className="btn btn-ghost" onClick={() => show(true)}>{tr("添加工作区")}</button>}
    {computer?.pending_workspaces?.map(ws =>
      <p key={ws.name}>{ws.name} · {tr("待重启")} · {ws.path}</p>)}
    {open && <WorkspaceSetup Dialog={ActionDialog} nodes={nodes} actions={{ ...folderActions,
      register: async (node, change) => {
        const result = await folderActions.register(node, change);
        replace(nodes.map(n => n.name === node ? result.status : n));
        return result;
      },
      add: async (node, project, afterRestart) => {
        const result = await folderActions.add(node, project, afterRestart);
        replace(nodes.map(n => n.name === result.name ? result : n));
      } }}
      onClose={() => show(false)} onAdded={() => show(false)}/>}
    {nodes.filter(node => node.online && node.info && (node.info.tools || node.info.runtimes?.length)).map(node =>
    (node.info!.workspaces?.length ? node.info!.workspaces : [{ name: "" }]).map(workspace =>
      <section key={JSON.stringify([node.name, workspace.name])}>
        <h3>{node.name}{workspace.name && ` / ${workspace.name}`}</h3>
        <RuntimeTools manage target={toolTarget(node, workspace.name)} onUpdate={update}/>
      </section>))}</>;
}
