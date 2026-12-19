// Callers supply newest-first proposals and completed design rounds.
export function schedule(policy, { cycle, failures, pending, designs }) {
  if (failures.length) return { mode: "regression", focus: "优先恢复失败路径并检查上下游" };
  const fresh = pending[0]?.cycle === cycle - 1;
  const last = Math.max(0, ...designs);
  if (pending.length && (fresh || (last && cycle - last < policy.interval))) {
    const item = fresh ? pending[0] : pending.at(-1);
    return { mode: "review", focus: "整合第 " + item.cycle + " 轮", item };
  }
  const journey = policy.journeys[designs.length % policy.journeys.length];
  return { mode: "design", ...journey };
}

const fields = ["baseline", "candidate", "desktop", "mobile", "cost", "counterexample"];
export function evidence(result, kind) {
  const lines = result?.split(/\r?\n/).filter(s => s.startsWith("UX_DESIGN="));
  if (lines?.length !== 1 || lines[0].length > 4000) return null;
  let data;
  try { data = JSON.parse(lines[0].slice("UX_DESIGN=".length)); }
  catch { return null; }
  return designRecord(data, kind);
}

export function designRecord(data, kind) {
  if (!["local", "structure"].includes(kind)) return null;
  const keys = kind === "structure" ? [...fields, "alternative", "replay"] : fields;
  if (!keys.every(key => typeof data?.[key] === "string" && data[key].trim())) return null;
  const record = Object.fromEntries(keys.map(key => [key, data[key].trim()]));
  if (new Set([record.baseline, record.candidate, record.alternative]).size !== 3) return null;
  return record;
}

export function requiresHold(candidate) {
  return !!candidate.kind && (!candidate.typed || !candidate.peerReplied ||
    !designRecord(candidate.evidence, candidate.kind));
}

// Adapt a conflicted design once. Its replacement needs fresh evidence and
// an independent vote on the new hash, just like any other design.
export function adaptConflict(plan) {
  const { item } = plan;
  if (plan.mode !== "review" || !item?.kind || item.adaptedFrom || requiresHold(item)) return plan;
  return { mode: "adapt", kind: item.kind, focus: "适配第 " + item.cycle + " 轮",
    source: { cycle: item.cycle, hash: item.hash }, patch: plan.patch };
}
