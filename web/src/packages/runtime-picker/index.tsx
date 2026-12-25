import { tr } from "@life-agent/language/locale";
import { useRef, useState, type ComponentType, type ReactNode } from "react";
import { SquareTerminal } from "lucide-react";
import { runtimeRows, type ToolChange, type ToolTarget } from "./choices";
import "./picker.css";

export type RuntimePickerProps = {
  Menu: ComponentType<{
    label: string; icon: ReactNode; value: string; title?: string; disabled?: boolean; summary?: string;
    action?: { label: string; run: () => void };
    choices: Array<{value: string; label: string; detail?: string}>; onChange: (name: string) => void;
  }>;
  Dialog: ComponentType<{
    title: string; busy: boolean; className: string; onDismiss: () => void; children: ReactNode;
  }>;
  target: ToolTarget;
  allowed?: string[];
  value?: string;
  label?: string;
  title?: string;
  disabled?: boolean;
  manage?: boolean;
  onSelect?: (name: string) => void;
  change: (request: ToolChange) => Promise<void>;
  nameOf: (name: string) => string;
  guidance: (name: string) => ReactNode;
};

export function RuntimePicker({ Menu, Dialog, target, allowed, value, label = tr("运行工具"), title, disabled, manage, onSelect,
  change, nameOf, guidance }: RuntimePickerProps) {
  const [opened, open] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const changing = useRef(false);
  const rows = runtimeRows(target, allowed);
  const ready = rows.filter(item => item.available || item.selectable);
  const row = rows.find(item => item.name === opened);
  const selected = rows.find(item => item.name === value);
  const { node, workspace, local } = target;
  const manager = local || target.project_tools;
  const canChoose = manager || target.choose_tool;
  function inspect(name: string) {
    setError("");
    open(name);
  }
  async function apply(action: ToolChange["action"], item = row) {
    if (!item || !canChoose || (action === "disable" && !manager) || disabled || changing.current) return;
    changing.current = true;
    setPending(true);
    setError("");
    try {
      await change({ node, workspace, runtime: item.name, action, key: item.key });
      if (action === "enable") onSelect?.(item.name);
      open("");
    } catch (reason) {
      open(item.name);
      setError(reason instanceof Error ? tr(reason.message) : tr("更新失败，请重新检测"));
    } finally {
      changing.current = false;
      setPending(false);
    }
  }
  const list = <div className="runtime-list" aria-label={label}>
    {rows.map(item => <button type="button" key={item.name} disabled={pending} onClick={() => inspect(item.name)}>
      {nameOf(item.name)}<span>{tr(item.detail)}</span>
    </button>)}
  </div>;
  const manageLabel = tr("管理运行工具");
  return <>
    {manage ? list : !ready.length && rows.length ?
      <button type="button" className="model-trigger" disabled={disabled} aria-haspopup="dialog"
        aria-label={label + "，" + manageLabel} onClick={() => inspect("@manage")}>
        <SquareTerminal size={15} aria-hidden/><span className="model-value">{tr("管理工具")}</span>
      </button> :
      <Menu label={label} icon={<SquareTerminal size={15} aria-hidden/>}
        title={title} disabled={disabled || pending || !ready.length} value={selected?.available ? selected.name : ""}
        summary={selected?.available ? undefined : !ready.length ? tr("暂无可用工具") : tr("选择工具")}
        choices={ready.map(item => ({ value: item.name, label: nameOf(item.name),
          detail: item.selectable ? tr("在此项目启用") : undefined }))}
        action={{ label: manageLabel, run: () => inspect("@manage") }}
        onChange={name => {
          const item = ready.find(item => item.name === name);
          if (item?.selectable) void apply("enable", item);
          else if (item?.available) onSelect?.(name);
        }}/>}
    {pending && !opened && <Dialog className="runtime-access" title={label} busy onDismiss={() => {}}>
      <p role="status">{tr("正在检查工具…")}</p>
    </Dialog>}
    {opened === "@manage" && <Dialog className="runtime-access" title={manageLabel} busy={false} onDismiss={() => open("")}>
      <h3>{manageLabel}</h3>
      <p>{node} / {workspace || tr("尚未添加项目")}</p>
      {list}
      <footer><button type="button" className="btn btn-quiet" onClick={() => open("")}>{tr("关闭")}</button></footer>
    </Dialog>}
    {row && <Dialog className="runtime-access" title={nameOf(row.name)} busy={pending} onDismiss={() => open("")}>
      <h3>{nameOf(row.name)} · {tr(row.detail)}</h3>
      <p>{node} / {workspace || tr("尚未添加项目")}{row.version && " · " + row.version}</p>
      {row.error && <p role="alert">{row.error}</p>}
      {row.available && row.name === "t3" && <p>{tr("已检查命令版本和会话参数。请确认 T3 服务已启动且模型可用。")}</p>}
      {row.state === "disabled" ? <p>{tr("电脑配置已明确关闭此工具。请在执行电脑检查配置，修改后重启工作台。")}</p> :
        row.state === "unsupported" ? <p>{tr("请检查节点版本和当前项目的工具设置。")}</p> :
        row.available && !row.granted ? <p>{tr("此工具由电脑配置管理，对该节点的工作区生效。")}</p> :
        <>
          {row.state === "wrong_cli" && <p>{tr("同名命令指向其他程序，已跳过。请检查执行电脑上的安装位置。")}</p>}
          {guidance(row.name)}
          {!workspace ? <p>{tr("先在电脑上添加允许访问的项目，再启用工具。")}</p> :
            !canChoose ? <p>{tr("请在执行电脑检查工具设置和节点版本，或使用已有管理权限的设备。")}</p> :
            row.granted && manager ? <p>{tr("停用后，这个项目不能再用它发起或继续任务。已有记录会保留，正在运行的任务不会停止。")}</p> :
            row.state === "detected" && <p>{row.key ? tr("确认后工作台可在这个项目调用该工具。启用不会发送草稿。") : tr("请确认项目路径有效，并将工具安装在项目目录之外。")}</p>}
        </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="btn btn-quiet" data-initial-focus disabled={pending} onClick={() => open("")}>{tr("关闭")}</button>
        {canChoose && row.state !== "disabled" && row.state !== "unsupported" && <>
          <button type="button" className="btn btn-ghost" disabled={pending || disabled} onClick={() => apply("refresh")}>{tr("重新检测")}</button>
          {row.key && ((row.granted && manager) || row.state === "detected") &&
            <button type="button" className="btn btn-primary" disabled={pending || disabled}
              onClick={() => apply(row.granted ? "disable" : "enable")}>{row.granted ? tr("在此项目停用") : tr("在此项目启用")}</button>}
        </>}
      </footer>
      {pending && <small role="status">{tr("正在检查工具…")}</small>}
    </Dialog>}
  </>;
}
