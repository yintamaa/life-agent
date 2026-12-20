import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./pd-goal.mjs";

function host() {
  const templates = [], sent = [];
  const state = {integration_supported:true,agent_ready:true, main:{id:"main"}, can_start_topic:true, notes:[], roles:[]};
  async function request(path, body) {
    if (path === "templates") {
      if (body) {
        templates.push({...body});
        state.roles.push({...body, kind:body.assistant_role, brief:body.notes, available:true});
      }
      return templates;
    }
    if (path === "assistant") return state;
    assert.equal(path,"assistant/messages");
    sent.push(body);
  }
  return {state, sent, request, templates};
}

test("只补缺少的角色，保留用户已修改的配置", async () => {
  const {templates, request, sent} = host();
  await run("install",request);
  await run("install",request);
  assert.equal(templates.length,2);
  templates[0].notes = "local";
  await assert.rejects(run("install",request), /同名/);
  assert.equal(sent.length,0);
});

test("不能抢占会话，也不能缺少复核角色", async () => {
  const {request,state,sent} = host();
  await assert.rejects(run("start",request));
  await run("install",request);
  for (const change of [{busy:true},{queued:1},{can_start_topic:false},{notes:[{state:"review"}]},{review_issue:"offline"}]) {
    const original = {...state};
    Object.assign(state,change);
    await assert.rejects(run("start",request));
    for (const k of Object.keys(change)) state[k] = original[k];
  }
  assert.equal(sent.length,0);
  await run("start",request);
  assert.match(sent[0].text, /默认入口.*隐藏前提.*紧接着的一步.*原起点复验/);
  assert.equal(sent[0].goal_mode,"team");
  assert.equal(sent[0].goal_limit,24);
  assert.equal(sent[0].require_integration,true);
  assert.equal(sent[0].main_id,"main");
});

test("只在指定团队目标成功后接续一次，切换话题或暂停即退出", async () => {
  const { follow } = await import("./pd-goal.mjs");
  const {request,state,sent} = host();
  await run("install",request);
  const goal = {id:"first", mode:"team", state:"active", target:"TASK-103 · PD RSI 首轮"};
  state.main.team = {goal};
  await assert.rejects(follow(request, async () => { goal.id = "other"; }), /变化/);
  await assert.rejects(follow(request, async () => { goal.state = "paused"; }), /暂停/);
  assert.equal(sent.length,0);
  goal.state = "active";
  await assert.rejects(follow(request,async () => {goal.state="done"}), /验收记录/);
  assert.equal(sent.length,0);
  goal.state="candidate";
  await follow(request,async () => { goal.state = "done"; goal.receipt={version:"v1",entry:"UI",result:"ok",recovery:"ok"}; });
  assert.equal(sent.length,1);
  let reads = 0;
  await assert.rejects(follow(async path => {
    if (++reads === 2) goal.id = "new";
    return request(path);
  }), /变化/);
  assert.equal(sent.length,1);
});

test("旧 Hub 或尚未落地的候选不能启动新一轮", async () => {
  const { request, state, sent } = host();
  await run("install", request);
  delete state.integration_supported;
  await assert.rejects(run("start", request), /升级/);
  state.integration_supported = true;
  state.main.team = { goal: { state: "candidate" } };
  await assert.rejects(run("start", request), /待落地/);
  assert.equal(sent.length, 0);
});
