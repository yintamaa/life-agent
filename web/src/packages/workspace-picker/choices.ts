export type Project = { name: string; path: string; worktree: boolean };
export type Access = "path" | "picker" | "restart";
export type Computer = {
  name: string; online: boolean; workspace_access?: Access;
  workspace_restart?: boolean; pending_workspaces?: readonly Project[];
  info?: { workspaces?: readonly Project[] | null };
};

export function workspaceKey(node: string, workspace: string) {
  return node + "\0" + workspace;
}

// Only advertised grants are runnable. An older executor may have some new
// registrations waiting for a restart. These can only hold a local draft.
export function workspaceChoices<T extends Computer>(nodes: readonly T[]) {
  return nodes.flatMap(node => {
    if (!node.online) return [];
    const active = node.info?.workspaces ?? [];
    const saved = node.workspace_restart ? node.pending_workspaces ?? [] : [];
    const choice = (ws: Project, pending: boolean) => ({ node, ws, pending, key: workspaceKey(node.name, ws.name) });
    return [...active.map(ws => choice(ws, false)), ...saved.filter(p => !active.some(w => w.name === p.name)).map(ws => choice(ws, true))];
  });
}

export type WorkspaceChoice = ReturnType<typeof workspaceChoices>[number];

export function matchesSelection(choice: WorkspaceChoice | undefined, path: string, worktree: string) {
  return !!choice && (!path || path === choice.ws.path) &&
    (!worktree || worktree === String(!!choice.ws.worktree));
}

// Only the initial successful read can choose for the user. A disappearing
// computer must not turn an unresolved choice into a silent default.
export function onlyWorkspace<T extends Computer>(nodes: readonly T[]) {
  const choices = workspaceChoices(nodes);
  return choices.length === 1 && !choices[0].pending && nodes.every(n => n.online) ? choices[0] : undefined;
}

export function projectName(project: Project, current: readonly Project[]) {
  const existing = current.find(ws => ws.path === project.path && ws.worktree === project.worktree);
  if (existing) return existing.name;
  const names = new Set(current.map(ws => ws.name));
  let name = project.name;
  for (let i = 2; names.has(name); i++) name = project.name + "-" + i;
  return name;
}
