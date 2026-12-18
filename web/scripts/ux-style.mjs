import { copyFile, mkdir, readFile, rename } from "node:fs/promises";
import { resolve } from "node:path";

const ranges = new Map(Object.entries({
  "min-width": [28, 52], "min-height": [28, 52], "padding-inline": [2, 24], "padding-block": [2, 16],
  gap: [2, 24], "border-radius": [2, 22], "font-size": [12, 20],
}));

// Parse numeric design decisions only. No arbitrary CSS, files, or executable responses.
export function proposal(text) {
  const lines = (text || "").split("\n").filter(line => line.startsWith("UX_STYLE="));
  if (lines.length !== 1 || lines[0].length > 4000) return;
  let styles;
  try { styles = JSON.parse(lines[0].slice(9)); } catch { return; }
  if (!styles || typeof styles !== "object") return;
  const selectors = Object.keys(styles).sort();
  if (selectors.length < 2 || selectors.length > 16) return;
  const output = [];
  for (const selector of selectors) {
    if (!/^\.[a-z][a-z0-9-]{1,50}(?: (?:\.[a-z][a-z0-9-]{1,50}|button|input|select|textarea|summary|a)){0,4}$/.test(selector)) return;
    const values = styles[selector];
    if (!values || !Object.keys(values).length) return;
    const declarations = [];
    for (const name of Object.keys(values).sort()) {
      const range = ranges.get(name);
      const value = values[name];
      if (!range || !Number.isInteger(value) || value < range[0] || value > range[1]) return;
      declarations.push(name + ": " + value + "px;");
    }
    output.push(selector + " { " + declarations.join(" ") + " }");
  }
  return output.join("\n");
}

export function approvedStyle(task, children) {
  if (task.status !== "idle" || task.team?.phase !== "done" || task.agent !== "ux-codex" || task.runtime !== "codex" ||
      !children.length || !children.every(c => c.agent === "ux-agy" && c.runtime === "agy" && c.status === "idle" && c.result)) return;
  const css = proposal(task.result);
  const reviews = children.filter(c => c.result.includes("UX_STYLE="));
  if (css && reviews.length && reviews.every(c => proposal(c.result) === css)) return css;
}

// Keep the old assets for open tabs. Replace the entry page only after all assets exist.
export async function publish(dist, root) {
  const html = await readFile(resolve(dist, "index.html"), "utf8");
  const names = [...html.matchAll(/"\/?(assets\/index-[\w-]+\.(js|css))"/g)];
  if (!["js", "css"].every(ext => names.some(m => m[2] === ext))) throw Error("缺失构建资源");
  await mkdir(resolve(root, "assets"), { recursive: true });
  for (const [, name] of names) await copyFile(resolve(dist, name), resolve(root, name));
  await copyFile(resolve(dist, "index.html"), resolve(root, "index.next"));
  await rename(resolve(root, "index.next"), resolve(root, "index.html"));
}
