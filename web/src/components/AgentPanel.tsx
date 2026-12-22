import { PairingLink } from "../packages/desk";
import { ArrowLeft, Maximize2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { subscribe } from "../api";
import { parseOutsideKey } from "../lib/agents";
import type { OutsideSession } from "../types";
import { OutsideDetail } from "./OutsideDetail";
import { TaskDetail } from "./TaskDetail";
import { PanelResize } from "./PanelResize";

/** One session can move between a preview and the main workspace without remounting. */
export function AgentPanel({ full, displayTitle, refreshOutside, taskId, onClose, onOpenFull, onOpen, agentTitles, outside }: {
  full: boolean;
  displayTitle?: string;
  refreshOutside: () => Promise<void>;
  taskId: string;
  onClose: () => void;
  onOpenFull: (id: string) => void;
  /** switch the panel to another task (e.g. a team lead's subtask) */
  onOpen: (id: string) => void;
  agentTitles?: Record<string, string>;
  /** sessions you run yourself (null until first loaded); a "x:<node>:<id>" key opens one of them */
  outside?: OutsideSession[] | null;
}) {
  const ext = parseOutsideKey(taskId);
  const [version, setVersion] = useState(0);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (full) return;
    const prev = document.activeElement;
    if (prev instanceof HTMLElement && !prev.closest(".agent-panel")) {
      returnFocusRef.current = prev;
    }
    return () => {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      if (target && target.isConnected) {
        requestAnimationFrame(() => {
          if (target.isConnected && document.activeElement === document.body) target.focus();
        });
      }
    };
  }, [full]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => setVersion((v) => v + 1), 250); });
    // Mock data and missed SSE ticks: a slow poll keeps the panel moving. An
    // outside session's transcript changes without any hub event, so poll it faster.
    const poll = setInterval(() => setVersion((v) => v + 1), ext ? 2000 : 5000);
    return () => { clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [!!ext]);
  useEffect(() => {
    if (full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && !document.querySelector("dialog[open], .modal-scrim")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, onClose]);

  return (
    <>
      {!full && <div className="agent-panel-scrim" onClick={onClose} aria-hidden />}
      <div className={full ? "main session-page" : "agent-panel"} role={full ? "main" : "complementary"}
        aria-label={full ? "会话" : "Agent 实时过程"}>
        {full ? (
          <>
            <button className="session-back icon-btn" aria-label="返回" title="返回" onClick={onClose}><ArrowLeft size={18}/></button>
            <PairingLink/>
          </>
        ) : (
          <div className="agent-panel-bar">
            <PanelResize />
            <span className="agent-panel-label">{ext ? "会话预览" : "Agent 实时过程"}</span>
            <PairingLink/>
            <button className="btn btn-quiet btn-sm" onClick={() => onOpenFull(taskId)} title="在主区打开">
              <Maximize2 size={14}/>展开
            </button>
            <button className="icon-btn" onClick={onClose} title="关闭（Esc）" aria-label="关闭"><X size={16} /></button>
          </div>
        )}
        {ext ? (
          <OutsideDetail displayTitle={displayTitle} key={taskId} refreshOutside={refreshOutside} onOpen={onOpenFull} node={ext.node} id={ext.id} version={version} listed={outside != null}
            session={outside?.find((o) => o.node === ext.node && o.id === ext.id)} />
        ) : (
          <TaskDetail key={taskId} displayTitle={displayTitle} taskId={taskId} version={version} onChanged={() => setVersion((v) => v + 1)} onOpen={onOpen} onParent={onOpenFull} agentTitles={agentTitles} />
        )}
      </div>
    </>
  );
}
