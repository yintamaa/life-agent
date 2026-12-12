import { Maximize2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { subscribe } from "../api";
import { parseOutsideKey } from "../lib/agents";
import type { OutsideSession } from "../types";
import { OutsideDetail } from "./OutsideDetail";
import { TaskDetail } from "./TaskDetail";

/**
 * Side panel with one agent's live session, opened from any agent row or
 * card without leaving the page. Beside the page on wide screens, over it
 * on narrow ones.
 */
export function AgentPanel({ taskId, onClose, onOpenFull, onOpen, agentTitles, outside }: {
  taskId: string;
  onClose: () => void;
  /** open the task on the 待办 page */
  onOpenFull: (id: string) => void;
  /** switch the panel to another task (e.g. a team lead's subtask) */
  onOpen: (id: string) => void;
  agentTitles?: Record<string, string>;
  /** sessions you run yourself (null until first loaded); a "x:<node>:<id>" key opens one of them */
  outside?: OutsideSession[] | null;
}) {
  const ext = parseOutsideKey(taskId);
  const session = ext && outside?.find((o) => o.node === ext.node && o.id === ext.id);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => setVersion((v) => v + 1), 250); });
    // Mock data and missed SSE ticks: a slow poll keeps the panel moving. An
    // outside session's transcript changes without any hub event, so poll it faster.
    const poll = setInterval(() => setVersion((v) => v + 1), ext ? 2000 : 5000);
    return () => { clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [!!ext]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="agent-panel-scrim" onClick={onClose} aria-hidden />
      <aside className="agent-panel" aria-label="Agent 实时过程">
        <div className="agent-panel-bar">
          <span className="agent-panel-label">{ext ? (session?.control?.lease ? "你开的会话 · 已接管" : "你开的会话 · 只读") : "Agent 实时过程"}</span>
          {!ext && <button className="icon-btn" onClick={() => onOpenFull(taskId)} title="在待办里打开"><Maximize2 size={14} /></button>}
          <button className="icon-btn" onClick={onClose} title="关闭（Esc）" aria-label="关闭"><X size={16} /></button>
        </div>
        {ext ? (
          <OutsideDetail key={taskId} node={ext.node} id={ext.id} version={version} listed={outside != null}
            session={session ?? undefined} />
        ) : (
          <TaskDetail taskId={taskId} version={version} onChanged={() => setVersion((v) => v + 1)} onOpen={onOpen} agentTitles={agentTitles} />
        )}
      </aside>
    </>
  );
}
