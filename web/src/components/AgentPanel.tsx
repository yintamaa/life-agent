import { tr } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { ArrowLeft, Maximize2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { subscribe } from "../api";
import { parseOutsideKey } from "../lib/agents";
import type { SessionOrigin } from "../packages/origin";
import type { OutsideSession, Task } from "../types";
import { OutsideDetail } from "./OutsideDetail";
import { TaskDetail } from "./TaskDetail";
import { PanelResize } from "./PanelResize";
import { UsageShortcut } from "./UsageShortcut";
import { DialogueContext } from "./DialogueContext";

/** One session can move between a preview and the main workspace without remounting. */
export function AgentPanel({ summary, full, hidden, displayTitle, refreshOutside, taskId, focusSeq, onClose, onOpenFull, onOpen, agentTitles, outside, retryListing, hubUnavailable }: {
  summary?: Task;
  full: boolean;
  hidden?: boolean;
  focusSeq?: number;
  displayTitle?: string;
  refreshOutside: () => Promise<void>;
  taskId: string;
  onClose: () => void;
  onOpenFull: (id: string) => void;
  /** switch the panel to another task (e.g. a team lead's subtask) */
  onOpen: (id: string) => void;
  agentTitles?: Record<string, string>;
  /** sessions you run yourself (null until first loaded); a "x:<node>:<id>" key opens one of them */
  outside?: (OutsideSession & SessionOrigin)[] | null;
  retryListing?: () => Promise<void>;
  hubUnavailable?: boolean;
}) {
  const ext = parseOutsideKey(taskId);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (ext || focusSeq) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; setVersion(v => v + 1); }, 250);
    });
    // Keep controls and approvals current if a change notification is lost.
    const poll = setInterval(() => setVersion(v => v + 1), 3000);
    return () => { clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [!!ext, focusSeq]);
  useEffect(() => {
    if (full || hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.repeat && !e.isComposing && e.keyCode !== 229 &&
          !document.querySelector("dialog[open], .modal-scrim")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, hidden, onClose]);

  return (
    <>
      {!full && !hidden && <div className="agent-panel-scrim" onClick={onClose} aria-hidden />}
      <div hidden={hidden} className={hidden ? undefined : full ? "main session-page" : "agent-panel"} role={full ? "main" : "complementary"}
        aria-label={full ? tr("会话") : tr("Agent 实时过程")}>
        {full ? (
          <>
            <button className="session-back icon-btn" aria-label={tr("返回")} title={tr("返回")} onClick={onClose}><ArrowLeft size={18}/></button>
            <DeskActions/>
          </>
        ) : (
          <div className="agent-panel-bar">
            <PanelResize />
            <span className="agent-panel-label">{ext ? tr("会话预览") : tr("Agent 实时过程")}</span>
            <UsageShortcut/>
            <button className="btn btn-quiet btn-sm" aria-label={tr("展开")} onClick={() => onOpenFull(taskId)} title={tr("在主区打开")}>
              <Maximize2 size={16}/><span>{tr("展开")}</span>
            </button>
            <button className="icon-btn panel-close" onClick={onClose} title={tr("关闭（Esc）")} aria-label={tr("关闭")}><X size={16} /></button>
            <DeskActions/>
          </div>
        )}
        {focusSeq ? (
          <DialogueContext key={taskId + ":" + focusSeq} id={taskId} seq={focusSeq} onOpen={onOpenFull}
            title={displayTitle || outside?.find(row => row.node === ext?.node && row.id === ext?.id)?.title}/>
        ) : ext ? (
          <OutsideDetail displayTitle={displayTitle} key={taskId} refreshOutside={refreshOutside} onOpen={onOpenFull} node={ext.node} id={ext.id} listed={outside != null}
            retryListing={retryListing} hubUnavailable={hubUnavailable}
            session={outside?.find((o) => o.node === ext.node && o.id === ext.id)} />
        ) : (
          <TaskDetail key={taskId} summary={summary} displayTitle={displayTitle} taskId={taskId} version={version} onChanged={() => setVersion((v) => v + 1)} onOpen={onOpen} onParent={onOpenFull} agentTitles={agentTitles} />
        )}
      </div>
    </>
  );
}
