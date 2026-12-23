import { tr } from "@life-agent/language/locale";
import { ArrowUp, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import { queueKey } from "./index";
import "./turn-stop.css";

const labels = { turn: "停止本轮", request: "请求停止", wait: "停止等待", queue: "取消排队" };
export type StopKind = keyof typeof labels;
export type StopAction = {
  kind: StopKind;
  onStop: () => void;
  disabled?: boolean;
  shortcut?: boolean;
};

/** One primary location. Only the idle send action can submit a form. */
export function TurnButton({ stop, label = tr("发送"), title = label, onSend, disabled, pending, showLabel, describedBy }: {
  stop?: StopAction;
  label?: string;
  title?: string;
  onSend?: () => void;
  disabled?: boolean;
  pending?: boolean;
  showLabel?: boolean;
  describedBy?: string;
}) {
  const lastPress = useRef<{ action: string; at: number }>();
  const button = useRef<HTMLButtonElement>(null);
  // Editing, queueing or taking a draft back ends a double-tap sequence,
  // even when the acknowledgement and the next click are very close.
  useEffect(() => {
    const doc = button.current!.ownerDocument;
    const reset = (event: Event) => {
      if (lastPress.current && !button.current?.contains(event.target as Node)) lastPress.current = undefined;
    };
    doc.addEventListener("input", reset, true);
    doc.addEventListener("click", reset, true);
    return () => {
      doc.removeEventListener("input", reset, true);
      doc.removeEventListener("click", reset, true);
    };
  }, []);
  const action = stop?.kind ?? "send";
  const name = stop ? tr(labels[stop.kind]) : label;
  const shortcut = stop && stop.shortcut !== false;
  const caption = showLabel || (stop && stop.kind !== "turn");
  // Replace the target when its purpose changes mid-press. A second tap
  // after a fast acknowledgement must not run the opposite action.
  return <button ref={button} key={action} type={stop || onSend ? "button" : "submit"}
    className={`btn btn-primary turn-button${caption ? " has-label" : ""}`}
    aria-label={name} title={stop ? shortcut ? tr("{0}（Esc）", name) : name : title}
    aria-keyshortcuts={shortcut ? "Escape" : undefined} aria-describedby={describedBy}
    disabled={stop ? stop.disabled : disabled} aria-disabled={stop ? undefined : pending || undefined}
    onClick={event => {
      const last = lastPress.current;
      const secondTap = event.detail > 0 && last && last.action !== action && event.timeStamp - last.at < 350;
      if ((!stop && pending) || secondTap) {
        event.preventDefault();
        return;
      }
      lastPress.current = { action, at: event.timeStamp };
      if (stop) stop.onStop();
      else onSend?.();
    }}>
    {caption && name}
    {stop ? <Square size={15} fill="currentColor" aria-hidden/> : <ArrowUp size={20} strokeWidth={2.2} aria-hidden/>}
  </button>;
}

/** Keep a labelled action when the host has no message editor. */
export function TurnStop({ compact, describedBy, ...stop }: StopAction & { compact?: boolean; describedBy?: string }) {
  return <TurnButton stop={stop} showLabel={!compact} describedBy={describedBy}/>;
}

/** Additional ways to deliver a draft never occupy the stop target. */
export function TurnOptions({ onQueue, onSteer, disabled, queueDisabled }: {
  onQueue: () => void;
  onSteer?: () => void;
  disabled?: boolean;
  queueDisabled?: boolean;
}) {
  return <>
    <button type="button" className="btn btn-quiet turn-action" disabled={disabled || queueDisabled} onClick={onQueue}
      aria-label={tr("排到下一轮")} title={tr("排到下一轮（{0}）", queueKey)}>{tr("排队")}</button>
    {onSteer && <button type="button" className="btn btn-quiet turn-action" disabled={disabled} onClick={onSteer}
      title={tr("立即插话（Enter）")}>{tr("插话")}</button>}
  </>;
}
