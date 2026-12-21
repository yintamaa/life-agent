import { useState } from "react";
import { Square } from "lucide-react";
import { api } from "../api";
import { isLive, stopLabel } from "../lib/task";
import type { Task } from "../types";

export function useAssistantStop(task: Task | null | undefined, busy: boolean, refresh: () => void, report: (message: string) => void) {
  const [stopping, setStopping] = useState(false);
  if (!task || !isLive(task.status)) return {};
  const label = stopLabel(task);
  const stop = async () => {
    if (busy || stopping) return;
    setStopping(true);
    report("");
    try {
      await api.taskCancel(task.id);
    } catch (error) {
      report((error as Error).message);
    } finally {
      setStopping(false);
      refresh();
    }
  };
  const button = <button className="composer-stop" type="button" onClick={stop} disabled={busy || stopping}
    aria-label={label} title={`${label}（Esc）`}><Square size={14}/></button>;
  return { stop, button, stopping };
}
