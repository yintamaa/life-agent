export const model = "gemini-4-neon-high";
export const lead = a => a?.agent === "ux-gemini" && a.runtime === "agy" && a.model === model;
export const reviewer = a => a?.agent === "ux-codex" && a.runtime === "codex";

export function ready(template, agents) {
  return template?.agent === "ux-gemini" && template.members?.length === 1 && template.members[0] === "ux-codex" &&
    [lead, reviewer].every(matches => agents.some(a => a.available && matches({ ...a, agent: a.name })));
}

// Collection can run more frequently. Every dispatch, including retries, shares this clock.
export function due(state, now = Date.now()) {
  if (!state.task && !state.submitted) return true;
  return now - Date.parse(state.submitted) >= 3600000;
}
