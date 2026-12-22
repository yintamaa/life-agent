import { tr } from "@life-agent/language/locale";
import { AGENT_STATE, noteAgentState } from "../lib/agents";
import { RoleBoard, type Assignment, type TeamRole } from "../packages/roles";
import type { Note } from "../types";

export function AssistantTeam({ roles, notes, peek, draft, disabled }: {
  roles: TeamRole[];
  notes: Note[];
  peek: (id: string) => void;
  draft?: () => void;
  disabled: boolean;
}) {
  const names = new Map(roles.map(role => [role.id, role.name]));
  const titles = new Map(notes.map(note => [note.id, note.title]));
  const assignments: Assignment[] = [];
  for (const note of notes) {
    if (!note.role_id || note.state === "closed" || !names.has(note.role_id)) continue;
    const prefix = names.get(note.role_id) + " · ";
    const specialty = note.agent_title.startsWith(prefix) ? note.agent_title.slice(prefix.length) + " · " : "";
    const target = note.review_of ? ` → ${titles.get(note.review_of) ?? note.review_of}` : "";
    assignments.push({
      id: note.id, roleId: note.role_id, title: specialty + note.title + target,
      status: AGENT_STATE[noteAgentState(note)].label,
      open: note.task_id ? () => peek(note.task_id) : undefined,
    });
  }
  return <RoleBoard title={tr("小刺团队")} roles={roles} assignments={assignments}
    manage={<a href="#/agents?tab=resident">{tr("管理角色")}</a>}
    empty={<p className="muted">{tr("在常驻 Agent 中添加执行和复核角色，小刺会按职责分工。")}</p>}>
    {draft && <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={draft}>{tr("起草团队任务")}</button>}
  </RoleBoard>;
}
