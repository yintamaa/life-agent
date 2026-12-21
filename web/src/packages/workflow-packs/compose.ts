import type { PackPlan, PackStep } from "./index";

export interface ComposedStep {
  id: string;
  source: string;
  refs: Record<string, string>;
  confirm: boolean;
}

export interface Composition {
  base: string;
  name: string;
  steps: ComposedStep[];
  result: string;
}

const labels: Record<string, string> = {
  subject: "主题", context: "参考内容", issue: "需求编号", question: "客户问题",
  id: "编号", title: "标题", revision: "版本", text: "草稿正文", instruction: "指令",
};
export const label = (field: string) => typeof labels[field] === "string" ? labels[field] : field;

export function sourceLabel(plan: PackPlan, ref: string) {
  const [source, field] = ref.split(".");
  const index = plan.steps.findIndex(step => step.id === source);
  return `${source === "input" ? "填写参数" : `第 ${index + 1} 步`} · ${label(field)}`;
}

export function copyStep(source: PackStep, id = source.id): ComposedStep {
  const refs: Record<string, string> = {};
  for (const [key, value] of Object.entries(source.args ?? {})) {
    if (typeof value !== "string") refs[key] = value.ref;
  }
  return { id, source: source.id, refs, confirm: !!source.confirm };
}

export function inputFields(fields: string[], copy?: Composition) {
  if (!copy) return fields;
  const refs = new Set(copy.steps.flatMap(step => Object.values(step.refs)));
  return fields.filter(field => refs.has(`input.${field}`));
}

export function outputFields(plan: PackPlan, steps: ComposedStep[]) {
  return steps.flatMap((step, index) => {
    const source = plan.steps.find(item => item.id === step.source);
    return Object.keys(source?.contract.outputs ?? {}).map(field => ({
      ref: `${step.id}.${field}`, index, field,
    }));
  });
}
