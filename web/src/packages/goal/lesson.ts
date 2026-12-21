import type { AssistantGoal } from "./types";

export function lessonMarkdown(goal: AssistantGoal) {
  const name = `goal-${goal.id.toLowerCase().replace(/[^a-z0-9-]/g, "")}`;
  const status = goal.lesson_review ? "经验已独立复核" : "经验未经独立复核，请先核实";
  return `---\nname: ${name}\ndescription: ${JSON.stringify("经验草稿 · " + status + " · " + goal.target.slice(0, 90))}\n---\n\n# 适用场景\n\n${goal.target}\n\n# 工作步骤\n\n${goal.lesson}\n\n# 验收参考\n\n${goal.evidence}\n`;
}

export function exportLesson(goal: AssistantGoal) {
  const body = lessonMarkdown(goal);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type: "text/markdown" }));
  link.download = "SKILL.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
