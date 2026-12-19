// The caller supplies snapshots for one device and fixture. Match by intent,
// including duplicate visits, without making incidental DOM/event counts goals.
export function evaluateJourney(before, after) {
  const changes = [];
  for (const key of ["flows", "inventory"]) {
    if (!before?.[key]?.length || !after?.[key]?.length) return { issue: "缺少 " + key };
    const remaining = [...after[key]];
    for (const row of before[key]) {
      const index = remaining.findIndex(next => next.name === row.name);
      if (!row.name || index < 0) return { issue: "缺测 " + row.name };
      const [next] = remaining.splice(index, 1);
      const metric = key === "flows" ? "actions" : "controls";
      if (![row[metric], next[metric]].every(n => Number.isInteger(n) && n >= 0))
        return { issue: "无效计数 " + row.name };
      if (row[metric] !== next[metric]) changes.push({ name: row.name, metric, before: row[metric], after: next[metric] });
      if (key === "flows") {
        if (!next.passed) return { issue: "流程失败 " + row.name };
      } else if (!safe(row, next)) return { issue: "可用性退化 " + row.name };
    }
    for (const next of remaining) {
      if (!next.name || (key === "flows" ? !next.passed : !safe({ overflow: 0, unnamed: 0, small: [], alerts: [] }, next)))
        return { issue: "新增场景异常 " + next.name };
    }
  }
  return { changes };
}

function safe(old, next) {
  return ["overflow", "unnamed"].every(key => Number.isFinite(next[key]) && next[key] >= 0 && next[key] <= old[key]) &&
    ["small", "alerts"].every(key => {
      const prior = [...old[key]];
      return next[key].every(label => {
        const index = prior.indexOf(label);
        if (index < 0) return false;
        prior.splice(index, 1);
        return true;
      });
    });
}
