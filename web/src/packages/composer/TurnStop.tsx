import { tr } from "@life-agent/language/locale";
import { Square } from "lucide-react";
import "./turn-stop.css";

const labels = { turn: "停止本轮", request: "请求停止", wait: "停止等待", queue: "取消排队" };
export type StopKind = keyof typeof labels;

/** The host chooses the available action and uses the same callback for Escape. */
export function TurnStop({ kind, onStop, disabled, compact, shortcut = true }: {
  kind: StopKind;
  onStop: () => void;
  disabled?: boolean;
  compact?: boolean;
  shortcut?: boolean;
}) {
  const label = tr(labels[kind]);
  return <button type="button" className={compact ? "composer-stop" : "btn btn-ghost turn-stop"}
    aria-label={label} title={shortcut ? tr("{0}（Esc）", label) : label}
    aria-keyshortcuts={shortcut ? "Escape" : undefined} disabled={disabled} onClick={onStop}>
    <Square size={14} aria-hidden/>{!compact && label}
  </button>;
}
