import { useState } from "react";
import { TurnStop } from "../packages/composer/TurnStop";
import { api } from "../api";
import { isLive, taskStopKind } from "../lib/task";
import type { Task } from "../types";

export function useAssistantStop(task: Task | null | undefined, busy: boolean, refresh: () => void, report: (message: string) => void) {
  const [stopping, setStopping] = useState(false);
  if (!task || !isLive(task.status)) return {};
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
  const button = <TurnStop compact kind={taskStopKind(task)} onStop={stop} disabled={busy || stopping}/>;
  return { stop, button, stopping };
}
