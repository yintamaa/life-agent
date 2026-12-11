import { AGENT_STATE, type AgentState } from "../lib/agents";

/**
 * Agent status mark. Each state has its own shape so colour is never the only
 * cue: working = turning arc, needs you = dot with a ring, queued = dashed ring,
 * review = half-filled dot, done = solid dot, failed = cross, stopped = hollow ring,
 * idle (a session of yours waiting for your next prompt) = small muted dot.
 */
export function StatusMark({ state, size = 14 }: { state: AgentState; size?: number }) {
  const label = AGENT_STATE[state].label;
  const c = 7;
  return (
    <svg className={`smark smark-${state}`} width={size} height={size} viewBox="0 0 14 14" role="img" aria-label={label}>
      {state === "working" && (
        <>
          <circle cx={c} cy={c} r={5} className="smark-track" />
          <path d="M7 2 A5 5 0 0 1 12 7" className="smark-arc" />
        </>
      )}
      {state === "needs" && (
        <>
          <circle cx={c} cy={c} r={5.5} className="smark-ring" />
          <circle cx={c} cy={c} r={3} className="smark-fill" />
        </>
      )}
      {state === "queued" && <circle cx={c} cy={c} r={4.5} className="smark-dash" />}
      {state === "review" && (
        <>
          <circle cx={c} cy={c} r={4.5} className="smark-line" />
          <path d="M7 2.5 A4.5 4.5 0 0 1 7 11.5 Z" className="smark-fill" />
        </>
      )}
      {state === "done" && <circle cx={c} cy={c} r={4} className="smark-fill" />}
      {state === "failed" && <path d="M4 4 L10 10 M10 4 L4 10" className="smark-x" />}
      {state === "stopped" && <circle cx={c} cy={c} r={4} className="smark-line" />}
      {state === "idle" && <circle cx={c} cy={c} r={2.5} className="smark-fill" />}
    </svg>
  );
}
