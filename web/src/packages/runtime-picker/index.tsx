import { useRef, useState, type ComponentType, type ReactNode } from "react";
import { SquareTerminal } from "lucide-react";
import { runtimeRows, type ToolChange, type ToolTarget } from "./choices";
import "./picker.css";

export type RuntimePickerProps = {
  Menu: ComponentType<{
    label: string; icon: ReactNode; value: string; title?: string; disabled?: boolean; summary?: string;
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

export function RuntimePicker({ Menu, Dialog, target, allowed, value, label = "运行工具", title, disabled, manage, onSelect,
  change, nameOf, guidance }: RuntimePickerProps) {
  const [opened, open] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const changing = useRef(false);
  const rows = runtimeRows(target, allowed);
  const row = rows.find(item => item.name === opened);
  const selected = rows.find(item => item.name === value);
  const { node, workspace, local } = target;
  function inspect(name: string) {
    setError("");
    open(name);
  }
  async function apply(action: ToolChange["action"]) {
    if (!row || !local || disabled || changing.current) return;
    changing.current = true;
    setPending(true);
    setError("");
    try {
      await change({ node, workspace, runtime: row.name, action, key: row.key });
      if (action === "enable") onSelect?.(row.name);
      open("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新失败，请重新检测");
    } finally {
      changing.current = false;
      setPending(false);
    }
  }
  return <>
    {manage ? <div className="runtime-list" aria-label={label}>
      {rows.map(item => <button type="button" key={item.name} onClick={() => inspect(item.name)}>
        {nameOf(item.name)}<span>{item.detail}</span>
      </button>)}
    </div> : <Menu label={label} icon={<SquareTerminal size={15} aria-hidden/>}
      title={title} disabled={disabled || !rows.length} value={selected?.available ? selected.name : ""}
      summary={selected?.available ? undefined : value && rows.length ? `${nameOf(value)} · 不可用` : rows.length ? "选择工具" : "暂无可用工具"}
      choices={rows.map(item => ({ value: item.name, label: nameOf(item.name), detail: item.available ? undefined : item.detail }))}
      onChange={name => rows.find(item => item.name === name)?.available ? onSelect?.(name) : inspect(name)}/>}
    {row && <Dialog className="runtime-access" title={nameOf(row.name)} busy={pending} onDismiss={() => open("")}>
      <h3>{nameOf(row.name)} · {row.detail}</h3>
      <p>{node} / {workspace || "尚未添加项目"}{row.version && " · " + row.version}</p>
      {row.error && <p role="alert">{row.error}</p>}
      {row.state === "disabled" ? <p>电脑配置已明确关闭此工具。请在执行电脑检查配置，修改后重启工作台。</p> :
        row.state === "unsupported" ? <p>请检查节点版本和当前项目的工具设置。</p> :
        row.available && !row.granted ? <p>此工具由电脑配置管理，对该节点的工作区生效。</p> :
        <>
          {row.state === "wrong_cli" && <p>同名命令指向其他程序，已跳过。请检查执行电脑上的安装位置。</p>}
          {guidance(row.name)}
          {!workspace ? <p>先在电脑上添加允许访问的项目，再启用工具。</p> :
            !local ? <p>请在执行电脑的「设置 → AI 工具与项目」管理工具。远程节点请在节点配置中启用。</p> :
            row.granted ? <p>停用后，这个项目不能再用它发起或继续任务。已有记录会保留，正在运行的任务不会停止。</p> :
            row.state === "detected" && <p>{row.key ? "确认后工作台可在这个项目调用该工具。启用不会发送草稿。" : "请确认项目路径有效，并将工具安装在项目目录之外。"}</p>}
        </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="btn btn-quiet" data-initial-focus disabled={pending} onClick={() => open("")}>关闭</button>
        {local && row.state !== "disabled" && row.state !== "unsupported" && <>
          <button type="button" className="btn btn-ghost" disabled={pending || disabled} onClick={() => apply("refresh")}>重新检测</button>
          {row.key && (row.granted || row.state === "detected") &&
            <button type="button" className="btn btn-primary" disabled={pending || disabled}
              onClick={() => apply(row.granted ? "disable" : "enable")}>{row.granted ? "在此项目停用" : "在此项目启用"}</button>}
        </>}
      </footer>
      {pending && <small role="status">正在检查工具…</small>}
    </Dialog>}
  </>;
}
