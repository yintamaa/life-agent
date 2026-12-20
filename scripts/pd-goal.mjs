// Local Hub adapter. The Hub owns all task state, turn limits and review gates.
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const roles = JSON.parse(readFileSync(new URL("../docs/pd/roles.json", import.meta.url)));
const target = `TASK-103 · PD RSI 产品缺口巡检。按 docs/pd/README.md 工作，读取 tasks/context/TASK-103.md 和当前实现。优先消除不熟悉配置文件的新用户从启动到第一条真实回复之间的阻断。不重复本轮只读历史或分发工作，避开并行 UX 巡检的改动。
从第一次安装、连上手机、接入已有工具、完成首个真实任务的路径出发。先对照 Persona 找出三个有证据的缺口，按阻断程度和验证成本排序，排除其他进行中任务，自动选一项最影响成功使用的问题。
先写用户路径。复核者只用新用户已有的信息从默认入口重走，主动寻找隐藏前提，验证失败恢复和达成目标后紧接着的一步。遇到阻断在授权内返工并从原起点复验，不能用示例或预填配置替代真实结果。
主会话负责调度和验收，给「产品负责人 · PD RSI」派隔离实现便签，交付可运行改进、测试和脱敏复现步骤。给「产品验收 · 独立复核」派同一版只读复核，失败针对性返工，返工后再次复核。按用户原始目标逐项列出正式入口、真实操作结果、失败恢复和未验证项。隔离复核仅为待落地候选，不允许宣称已上线。只在任务工作树交付候选，不提交、不发布、不操作账号、凭证、用户私有内容或改变权限，不引入演示数据。总结改前改后、未验证项、候选位置和下一优先项。`;

// Follow exactly one team goal. A pause, cancellation or topic switch ends the watch.
export async function follow(request, sleep = wait) {
  let expected;
  for (let attempt = 0; attempt < 120; attempt++) {
    const state = await request("assistant");
    const goal = state.main?.team?.goal;
    if (!goal?.id || goal.mode !== "team" || !goal.target?.startsWith("TASK-103 · PD RSI"))
      throw Error("当前没有 PD 团队目标");
    expected ??= {main:state.main.id, goal:goal.id};
    if (expected.main !== state.main.id || expected.goal !== goal.id) throw Error("当前目标已变化");
    if (goal.state === "done" && !goal.receipt) throw Error("缺少正式入口验收记录");
    if (goal.state === "done" && state.can_start_topic && !state.busy)
      return run("start", request, expected);
    if (!["active","candidate","done"].includes(goal.state)) throw Error("目标已暂停或结束，停止接续");
    await sleep(15000);
  }
  throw Error("等待超过 30 分钟，本次不再接续");
}

export async function run(action, request, expected) {
  if (action === "follow") return follow(request);
  if (!["status", "install", "start"].includes(action)) throw Error("用法：node scripts/pd-goal.mjs status|install|start|follow");
  if (action === "install") {
    const current = await request("templates");
    for (const role of roles) {
      const existing = current.filter(t => t.name === role.name);
      if (existing.length > 1 || (existing.length && Object.keys(role).some(k => existing[0][k] !== role[k])))
        throw Error("已有同名角色配置不同，已保留原配置");
    }
    for (const role of roles) if (!current.some(t => t.name === role.name)) await request("templates", role);
  }
  const state = await request("assistant");
  const goal = state.main?.team?.goal;
  if (expected && (state.main?.id !== expected.main || goal?.id !== expected.goal || goal.state !== "done" || !goal.receipt))
    throw Error("当前目标已变化");
  const supported = state.integration_supported === true;
  const ready = roles.every(role => {
    const matches = state.roles.filter(r => r.name === role.name);
    const r = matches[0];
    return matches.length === 1 && r.available && r.kind === role.assistant_role && r.agent === role.agent && r.brief === role.notes;
  });
  if (action !== "start") return {
    ready, integration_supported: supported, busy: state.busy, goal: goal && {pd: goal.target.startsWith("TASK-103 · PD RSI"), state: goal.state, turns: goal.turns, limit: goal.limit},
    notes: state.notes.filter(n => goal?.notes?.includes(n.id)).map(n => ({state:n.state, task:n.task_status, approvals:n.pending_approvals}))
  };
  if (!supported) throw Error("当前 Hub 缺少正式入口验收，请先升级再启动");
  if (goal?.state === "candidate") throw Error("当前候选待落地，不能覆盖");
  if (!ready || !state.agent_ready || state.review_issue) throw Error("请检查角色预设、执行节点与独立复核配置");
  if (state.busy || state.queued || (state.main && !state.can_start_topic) || state.notes.some(n => n.state !== "closed"))
    throw Error("已有会话或目标未收尾，不重复启动");
  await request("assistant/messages", {main_id: state.main?.id, runtime: state.runtime, mode:state.main ? "new_topic" : undefined, require_integration:true, goal_mode:"team", goal_limit:24, text:target});
  return "已提交团队目标";
}

async function hub(path, body) {
  const response = await fetch("http://127.0.0.1:7788/api/" + path, {
    method:body ? "POST" : "GET", redirect:"error", signal:AbortSignal.timeout(15000),
    headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  });
  if (!response.ok) throw Error("Hub HTTP " + response.status + "，请先查看目标状态");
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run(process.argv[2] ?? "status", hub).then(console.log).catch(e => { console.error(e.message); process.exitCode = 1; });
