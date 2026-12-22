import { tr } from "@life-agent/language/locale";
import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import "./project-tabs.css";

export type ProjectChoice = { key: string; aliases?: string[]; name: string; detail?: string; menuOnly?: boolean };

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

export function ProjectTabs({ choices, tabs, value, onChange }: {
  choices: ProjectChoice[];
  tabs: ProjectChoice[];
  value?: ProjectChoice;
  onChange: (choice?: ProjectChoice) => void;
}) {
  const [showOlder, setShowOlder] = useState(false);
  const recent = choices.filter(choice => !choice.menuOnly || choice.key === value?.key);
  if (!value && choices.length < 2) return null;
  const missing = value && !choices.some(choice => choice.key === value.key);
  return <div className="project-tabs" role="group" aria-label={tr("按项目筛选")}>
    <button type="button" aria-pressed={!value} onClick={() => onChange()}>{tr("全部项目")}</button>
    {tabs.map(tab => <button type="button" key={tab.key} aria-pressed={tab.key === value?.key}
      title={tab.detail || tab.name} onClick={() => onChange(tab)}>
      <bdi>{tab.name}</bdi>
    </button>)}
    <label className="project-menu" title={tr("选择项目")}>
      <ChevronDown size={16} aria-hidden/>
      <select aria-label={tr("选择项目")} value={value?.key ?? ""}
        onChange={event => {
          if (event.target.value === "toggle-older") {
            setShowOlder(!showOlder);
            return;
          }
          setShowOlder(false);
          onChange(choices.find(choice => choice.key === event.target.value));
        }}>
        <option value="">{tr("全部项目")}</option>
        {missing && <option value={value.key}>{value.detail || value.name}</option>}
        {(showOlder ? choices : recent).map(choice => <option key={choice.key} value={choice.key}>
          {choice.detail || choice.name}
        </option>)}
        {recent.length < choices.length && <option value="toggle-older">
          {showOlder ? tr("收起更早项目") : tr("显示更早项目（{0}）", choices.length - recent.length)}
        </option>}
      </select>
    </label>
  </div>;
}
