import { tr } from "@life-agent/language/locale";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown, Folder, History, LayoutGrid } from "lucide-react";
import "./project-tabs.css";

type MenuLabel = { label: string; detail?: string };
export type ProjectChoice = { key: string; aliases?: string[]; name: string; detail?: string; menu?: MenuLabel; menuOnly?: boolean };

type ProjectMenu = ComponentType<{
  className: string; label: string; icon: ReactNode; optionIcon: ReactNode; align: "end";
  value: string; choices: Array<MenuLabel & { value: string }>; onChange: (key: string) => void;
  emptyLabel: string; searchLabel?: string; footer?: () => ReactNode;
}>;

export function selectedProject(choices: ProjectChoice[], selection?: ProjectChoice) {
  if (!selection) return;
  const exact = choices.find(choice => choice.key === selection.key);
  if (exact) return exact;
  const matches = choices.filter(choice => choice.aliases?.includes(selection.key) || selection.aliases?.includes(choice.key));
  return matches.length === 1 ? matches[0] : selection;
}

export function projectShortcuts(choices: ProjectChoice[], previous: string[], selected?: ProjectChoice) {
  const byKey = new Map(choices.map(choice => [choice.key, choice]));
  const pinned = previous.flatMap(key => byKey.get(key) ?? []).filter(choice => !choice.menuOnly);
  const tabs = [...pinned, ...choices.filter(choice => !choice.menuOnly && !previous.includes(choice.key))].slice(0, 2);
  if (selected && !tabs.some(tab => tab.key === selected.key)) {
    tabs.splice(1, 1, selected);
  }
  return tabs;
}

export function useProjectTabs(choices: ProjectChoice[]) {
  const [selection, select] = useState<ProjectChoice>();
  const [keys, keep] = useState<string[]>([]);
  const value = selectedProject(choices, selection);
  const tabs = projectShortcuts(choices, keys, value);
  useEffect(() => {
    if (keys.length !== tabs.length || tabs.some((tab, index) => tab.key !== keys[index])) {
      keep(tabs.map(tab => tab.key));
    }
  }, [keys, tabs]);
  return { choices, tabs, value, onChange: select };
}

export function ProjectTabs({ choices, tabs, value, onChange, Menu }: {
  Menu: ProjectMenu;
  choices: ProjectChoice[];
  tabs: ProjectChoice[];
  value?: ProjectChoice;
  onChange: (choice?: ProjectChoice) => void;
}) {
  const [showOlder, setShowOlder] = useState(false);
  if (!value && choices.length < 2) return null;
  const remaining = choices.filter(choice => !tabs.some(tab => tab.key === choice.key));
  const recent = remaining.filter(choice => !choice.menuOnly);
  const older = remaining.length - recent.length;
  const items = showOlder ? remaining : recent;
  return <div className="project-tabs" role="group" aria-label={tr("按项目筛选")}>
    <button type="button" className="project-all" aria-label={tr("全部项目")} aria-pressed={!value} onClick={() => onChange()}>
      <LayoutGrid size={14} aria-hidden/><span>{tr("全部项目")}</span><span className="project-all-short">{tr("全部")}</span>
    </button>
    {tabs.length > 0 && <div className="project-shortcuts">
      {tabs.map(tab => <button type="button" key={tab.key} aria-pressed={tab.key === value?.key}
        title={tab.detail || tab.name} onClick={() => onChange(tab)}>
        <bdi>{tab.name}</bdi>
      </button>)}
    </div>}
    {remaining.length > 0 && <Menu className="project-menu" label={tr("选择项目")} align="end" value="" icon={null}
      optionIcon={<Folder size={17} aria-hidden/>} emptyLabel={tr("没有其他近期项目")}
      searchLabel={items.length > 5 ? tr("搜索项目、电脑或路径") : undefined}
      choices={items.map(({ key, name, detail, menu }) => ({
        value: key, ...(menu ?? { label: name, detail: detail !== name ? detail : undefined }),
      }))}
      onChange={key => {
        const selected = items.find(item => item.key === key);
        if (!selected) return;
        setShowOlder(false);
        onChange(selected);
      }}
      footer={older ? () => <button type="button" className="project-older" aria-expanded={showOlder}
        onClick={() => setShowOlder(!showOlder)}>
        <History size={16} aria-hidden/>{showOlder ? tr("收起更早项目") : tr("显示更早项目（{0}）", older)}
        <ChevronDown size={15} aria-hidden/>
      </button> : undefined}/>}
  </div>;
}
