import { tr } from "@life-agent/language/locale";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import "./roles.css";

export interface TeamRole {
  id: string;
  name: string;
  kind: "worker" | "reviewer";
  agent: string;
  brief: string;
  available: boolean;
}

export interface Assignment {
  id: string;
  roleId: string;
  title: string;
  status: string;
  open?: () => void;
}

export function RoleBoard({ title, roles, assignments = [], manage, empty, children }: {
  title: string;
  roles: TeamRole[];
  assignments?: Assignment[];
  manage?: ReactNode;
  empty?: ReactNode;
  children?: ReactNode;
}) {
  const grouped = new Map<string, Assignment[]>();
  for (const item of assignments) {
    const group = grouped.get(item.roleId);
    if (group) group.push(item);
    else grouped.set(item.roleId, [item]);
  }
  return <section className="role-board" aria-label={title}>
    <div className="role-heading">{title} <span>{roles.length}</span>{manage}</div>
    {!roles.length && empty}
    {roles.map(role => {
      const assigned = grouped.get(role.id) ?? [];
      return <div className="role-seat" key={role.id}>
        <details>
          <summary>
            <b aria-hidden>{Array.from(role.name)[0]}</b>
            <span>{role.name}<small>{role.kind === "reviewer" ? tr("只读复核") : tr("执行")}</small></span>
            <small>{!role.available ? tr("不可用") : assigned.length ? tr("{0} 项", assigned.length) : tr("待命")}</small>
            <ChevronDown size={14} aria-hidden/>
          </summary>
          <p>{role.agent} · {role.brief}</p>
        </details>
        {assigned.map(item => <button type="button" key={item.id} disabled={!item.open} onClick={item.open}>
          {item.status} · {item.title}
        </button>)}
      </div>;
    })}
    {roles.length > 0 && children}
  </section>;
}
