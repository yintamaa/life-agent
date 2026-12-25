import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { phoneTransport } from "../src/packages/phone/index.ts";

async function server(t) {
  const v = await createServer({configFile:false,envFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true}, esbuild:{jsx:"automatic"}, appType:"custom"});
  t.after(() => v.close());
  return v;
}

test("发送和停止共用一个主按钮，停止不提交表单，也不继承空草稿的禁用状态", async t => {
  const v = await server(t);
  const { TurnButton } = await v.ssrLoadModule("/src/packages/composer/TurnStop.tsx");
  const render = props => renderToStaticMarkup(createElement(TurnButton, props));
  assert.match(render({}), /type="submit".*aria-label="发送"/);
  assert.match(render({ onSend() {} }), /type="button".*aria-label="发送"/);
  for (const [kind, name] of Object.entries({turn:"停止本轮", queue:"取消排队", wait:"停止等待", request:"请求停止"})) {
    const stop = { kind, onStop() {} };
    const html = render({ stop, disabled: true });
    assert.equal(html.match(/<button/g)?.length, 1);
    assert.match(html, /type="button"/);
    assert.ok(html.includes(`aria-label="${name}"`));
    assert.doesNotMatch(html, /发送|disabled|type="submit"/);
    assert.match(html, /aria-keyshortcuts="Escape"/);
    if (kind !== "turn") assert.ok(html.includes(">" + name + "<"));
    const waiting = render({ stop: { ...stop, disabled: true, shortcut: false } });
    assert.match(waiting, /disabled=""/);
    assert.doesNotMatch(waiting, /Escape|Esc/);
  }
});

test("停止失败区分明确拒绝和回执未知，保留服务端给出的恢复方式", async t => {
  const v = await server(t);
  const { ApiError, stopFailure } = await v.ssrLoadModule("/src/api.ts");
  const conflict = new ApiError(409, "轮次已变化，请刷新");
  assert.equal(stopFailure(conflict), conflict);
  assert.match(stopFailure(new ApiError(401, "401")).message, /重新连接/);
  assert.match(stopFailure(new ApiError(403, "403")).message, /无权停止/);
  for (const failure of [new TypeError("Failed to fetch"), new Error("network offline"), new ApiError(502, "502")]) {
    assert.match(stopFailure(failure).message, /未确认.*查看本轮状态/);
  }
});

test("五个工具入口的草稿都能从普通入口找回，列表不暴露正文或本机目录", async t => {
  const v = await server(t);
  const { drafts } = await v.ssrLoadModule("/src/lib/useSessionDraft.ts");
  const { newDraftKey, useNewDrafts } = await v.ssrLoadModule("/src/lib/useTaskDraft.ts");
  const { RUNTIME_LABEL } = await v.ssrLoadModule("/src/lib/task.ts");
  const tools = Object.keys(RUNTIME_LABEL);
  for (const runtime of tools) {
    const key = newDraftKey(runtime);
    drafts.replace(key, drafts.read(key), { text:"private", fields:{runtime, target:"node\0project", path:"/hidden"} });
  }
  let list;
  function Picker() { list = useNewDrafts(); return null; }
  renderToStaticMarkup(createElement(Picker));
  assert.deepEqual(list.map(item => item.href), [...tools].reverse().map(tool => "#/new?tool=" + tool));
  assert.doesNotMatch(JSON.stringify(list), /private|hidden/);
  assert(list.every(item => item.label.includes("project")));
});

test("发送未确认时复用操作号，明确拒绝或更改目标后换号，只在成功后清稿", async t => {
  const v = await server(t);
  const { ApiError } = await v.ssrLoadModule("/src/api.ts");
  const { useTaskDraft } = await v.ssrLoadModule("/src/lib/useTaskDraft.ts");
  let current;
  function Form() { current = useTaskDraft("new:"); return null; }
  function open() {
    renderToStaticMarkup(createElement(Form));
    return current;
  }
  open().edit("sample", { model:"one" });
  const keys = [];
  const reject = async status => {
    await open().send(async key => { keys.push(key); throw new ApiError(status, String(status)); }, assert.fail);
    assert.equal(open().text, "sample");
  };
  await reject(502);
  assert.match(open().error, /会话可能已创建/);
  await reject(408);
  await reject(409);
  await reject(403);
  assert.equal(new Set(keys).size, 1);
  await reject(502);
  assert.notEqual(keys[4], keys[0]);
  open().edit("sample", { model:"two" });
  await open().send(async key => { keys.push(key); return "created"; }, result => assert.equal(result, "created"));
  assert.notEqual(keys[4], keys[5]);
  assert.equal(open().text, "");
  assert.equal(open().error, "");
});

test("模型目录控制等级，切换后不会把原模型的档位当作受支持", async t => {
  const v = await server(t);
  const { effortOptions, effortName, EffortPicker } = await v.ssrLoadModule("/src/packages/model-picker/index.tsx");
  const catalog = {runtime:"codex", default:"one", can_effort:true, effort:"high",
    models:[{id:"one",efforts:["low","high","ultra","persistent","high"]},{id:"two",efforts:["low"]}]};
  assert.deepEqual(effortOptions(catalog).levels,["low","high","ultra","persistent"]);
  assert.deepEqual(effortOptions(catalog,"two"),{levels:["low"],defaultLevel:""});
  const fallback = { ...catalog, effort: "unavailable", models: [{...catalog.models[0], default_effort:"low"}] };
  assert.equal(effortOptions(fallback).defaultLevel,"low");
  assert.equal(effortOptions({...fallback,effort:"high"}).defaultLevel,"high");
  assert.equal(effortName("persistent"),"持续");
  assert.equal(effortName("future"),"future");
  const html = renderToStaticMarkup(createElement(EffortPicker,{catalog,model:"two",value:"ultra",onChange(){}}));
  assert.match(html,/aria-label="思考等级，超高（请重选）"/);
  const pick = value => renderToStaticMarkup(createElement(EffortPicker,{catalog,value,onChange(){}}));
  assert.match(pick("low"), /aria-label="思考等级，低"/);
  assert.match(pick(""), /aria-label="思考等级，默认（高）"/);
  assert.match(pick(""), /aria-haspopup="dialog"/);
  assert.doesNotMatch(pick("low"), /<select|low/);
  assert.match(html,/请重选/);
  assert.doesNotMatch(html,/persistent/);
  for (const runtime of ["t3","traecli"]) {
    const text = renderToStaticMarkup(createElement(EffortPicker,{catalog:{runtime},value:"",onChange(){}}));
    assert.match(text,/原工具管理/);
    assert.doesNotMatch(text,/<select|aria-haspopup/);
  }
});

test("模型菜单按名称和 ID 搜索，跟随默认和明确选择相同模型仍可区分", async t => {
  const v = await server(t);
  const { modelOptions, ModelMenu, EffortMenu } = await v.ssrLoadModule("/src/packages/model-picker/index.tsx");
  const { filterChoices } = await v.ssrLoadModule("/src/packages/model-picker/ChoiceMenu.tsx");
  const catalog = { default:"a/v1", models:[
    {id:"a/v1", name:"Long Model · A"}, {id:"b/v2", name:"Long Model · B"}, {id:"other"}
  ]};
  const { choices } = modelOptions(catalog);
  assert.deepEqual(filterChoices(choices, "  LONG  /v2 ").map(item => item.value), ["b/v2"]);
  assert.deepEqual(filterChoices(choices, "a/v1").map(item => item.value), ["a/v1"]);
  assert.deepEqual(filterChoices(choices, "默认").map(item => item.value), [""]);
  assert.equal(filterChoices(choices, "  ").length, 4);
  assert.deepEqual(filterChoices(choices, "unknown"), []);
  const render = (value, manual = false) => renderToStaticMarkup(createElement(ModelMenu, {
    catalog, value, manual, onChange(){}, onCustom(){},
  }));
  assert.match(render(""), /模型，跟随默认，Long Model · A/);
  assert.match(render("a/v1"), />Long Model · A</);
  assert.doesNotMatch(render("a/v1"), /跟随默认|model-badge/);
  assert.match(render("other"), /模型，other/);
  assert.match(render("my-id",true), /模型，my-id/);
  const pending = renderToStaticMarkup(createElement(EffortMenu, {
    pending:true, disabled:true, levels:["low"], value:"low", onChange(){},
  }));
  assert.match(pending, /思考等级，待应用 低/);
  assert.match(pending, /disabled/);
  assert.doesNotMatch(pending, /默认/);
});

test("输入模型 ID 时回车不提交外层消息，保留输入法确认", async t => {
  const v = await server(t);
  const { ModelIdInput } = await v.ssrLoadModule("/src/packages/model-picker/index.tsx");
  const changes = [];
  const input = ModelIdInput({ value: "", onChange: value => changes.push(value) });
  input.props.onChange({ target: { value: "  custom/model  " } });
  assert.deepEqual(changes, ["custom/model"]);
  const prevented = [];
  for (const [key, isComposing] of [["Enter",true], ["Enter",false], ["Tab",false]]) {
    input.props.onKeyDown({ key, nativeEvent: { isComposing }, preventDefault: () => prevented.push([key,isComposing]) });
  }
  assert.deepEqual(prevented, [["Enter",false]]);
});

test("工作台只显示真实动态，待处理优先，手动和自动任务可区分", async t => {
  const v=await server(t);
  const { orderedActivity, filterActivity, ActivityInbox }=await v.ssrLoadModule("/src/packages/inbox/activity.tsx");
  const { workMessages }=await v.ssrLoadModule("/src/lib/workMessages.ts");
  const now="2026-12-20T12:21:23Z", earlier="2026-12-20T12:00:00Z";
  const task={runtime:"codex",status:"idle",updated_at:now};
  const rows=workMessages([{...task,id:"empty"},{...task,id:"ok",result:"real reply"},
    {...task,id:"err",status:"failed",error:"stopped",automatic:true,updated_at:earlier},
    {...task,id:"pending",pending_approvals:1}],[
      {state:"stopped",id:"hidden",node:"old",last_text:"ignore",runtime:"agy"},
      {state:"needs",id:"q",node:"dev",title:"Question",runtime:"codex",updated_at:now}]);
  const list=orderedActivity([...rows,...rows]);
  assert.equal(list.length,4);
  assert.equal(list.at(-1).id,"ok");
  assert.equal(filterActivity(list,"action","",new Set()).length,3);
  assert.deepEqual(filterActivity(list,"automatic","",new Set()).map(x=>x.id),["err"]);
  assert.equal(filterActivity(list,"all","question",new Set())[0].id,"x:dev:q");
  assert.equal(filterActivity(list,"new","",new Set([JSON.stringify(["ok","reply",now])])).length,3);
  const render=(items,state="ok")=>renderToStaticMarkup(createElement(ActivityInbox,{items,state,onOpen(){},onRefresh(){},onCreate(){}}));
  assert.match(render([]),/新建会话/);
  assert.match(render(rows,"error"),/重试/);
  assert.match(render(rows,"error"),/real reply/);
  assert.doesNotMatch(render(rows),/ignore/);
});

test("手机消息区分未开启、等待首条、权限不足和状态读取失败", async t => {
  const v = await server(t);
  const { awaitingFirstMessage, ReceiverHelp } = await v.ssrLoadModule("/src/packages/inbox/receiver.tsx");
  const sources = [{id:"sms", platform:"sms", state:"connecting"}, {id:"mail", platform:"mail", state:"ok"}];
  assert.equal(awaitingFirstMessage(sources, []), false);
  assert.equal(awaitingFirstMessage(sources, ["sms"]), true);
  assert.equal(awaitingFirstMessage(sources, ["missing"]), false);
  assert.equal(awaitingFirstMessage([{...sources[0], counts:{all:1}}], []), false);
  const render = (platform, info) => renderToStaticMarkup(createElement(ReceiverHelp,
    { platform, info, settings:"#/settings?section=receiver", phone:"life-agent://phone/settings", retry(){} }));
  assert.match(render("android", {ingest:false}),/电脑未开启/);
  assert.doesNotMatch(render("android", {ingest:false}),/href/);
  for (const info of [{ingest:false, manage:true}, {ingest:false, pairing:true}]) {
    assert.match(render("web", info),/section=receiver/);
  }
  assert.match(render("android", {ingest:true}),/打开手机设置/);
  assert.match(render("ios", {ingest:true}),/iOS 无法读取/);
  assert.doesNotMatch(render("ios", {ingest:true}),/打开手机设置/);
  assert.match(render("android", null),/重试/);
  assert.doesNotMatch(render("android", null),/未开启/);
});

test("iOS 原生请求带租约并区分 GET 与写入，绝不向跨域目标发送", async () => {
  const calls=[];
  const port={ios:true,postMessage(s){ const m=JSON.parse(s);calls.push(m);port.onmessage({data:JSON.stringify({id:m.id,status:200,body:"{}"})}); }};
  const send=phoneTransport(port);
  await send("/api/outside/n/thread/native?effort=1",{method:"GET",headers:{"X-Outside-Lease":"lease"}});
  assert.equal(calls[0].headers["x-outside-lease"],"lease");
  await send("/api/outside/n/thread/control",{method:"POST",body:"{}",headers:{"Idempotency-Key":"move"}});
  assert.equal(calls[1].headers["idempotency-key"],"move");
  for(const path of ["//other/api", "/api/test#frag", "https://untrusted.invalid/api/", "/api/\\x"])
    await assert.rejects(send(path,{method:"GET"}));
  assert.equal(calls.length,2);
});

test("工作台默认只跟随受支持的档位，另选等级时不显示错误的来源", async t => {
  const v = await server(t);
  const { effortOptions, EffortPicker } = await v.ssrLoadModule("/src/packages/model-picker/index.tsx");
  const catalog = { runtime:"codex", default:"one", can_effort:true, effort:"medium", workspace_effort:"high",
    models:[{id:"one",efforts:["medium","high"]}, {id:"two",efforts:["low","high"]},
      {id:"three",efforts:["low"],default_effort:"low"}] };
  const render = (model, value="") => renderToStaticMarkup(createElement(EffortPicker,{catalog, model, value, onChange(){}}));
  assert.equal(effortOptions(catalog).defaultLevel,"high");
  assert.equal(effortOptions(catalog,"two").defaultLevel,"high");
  assert.match(render("one"),/思考等级，工作台默认（高）/);
  assert.match(render("three"),/思考等级，默认（低）/);
  assert.match(render("three"),/当前模型不支持工作台默认/);
  assert.doesNotMatch(render("three","low"),/工作台默认/);
  assert.doesNotMatch(render("unknown"),/工作台默认（高）/);
  assert.equal(effortOptions({...catalog,workspace_effort:""}).defaultLevel,"medium");
  for (const runtime of ["agy","claude-code"]) {
    assert.equal(effortOptions({runtime,can_effort:true,workspace_effort:"max"}).defaultLevel,"max");
  }
});

test("工作台设置的表单可清除显式默认值，提交不包含其他分组", async t => {
  const v=await server(t);
  const { ConfigForm, changes }=await v.ssrLoadModule("/src/packages/preferences/index.tsx");
  const fields=[{key:"reasoning.codex", group:"reasoning", kind:"choice", label:"Codex", value:"high", options:["","high"]},
    {key:"triage.vip", group:"triage", kind:"list",label:"联系人",value:""}];
  const snapshot={version:"1",fields}, draft={"reasoning.codex":"", "triage.vip":"未提交"};
  const html=renderToStaticMarkup(createElement(ConfigForm,{
    editor:{snapshot,draft,review:[]},
    groups:[{id:"reasoning",title:"默认思考等级",hint:"",optionLabel:v=>v || "跟随工具默认"}]}));
  assert.match(html,/<select/);
  assert.match(html,/<option value="" selected="">跟随工具默认/);
  assert.match(html,/1 项未保存/);
  assert.doesNotMatch(html,/待重启|联系人|未提交/);
  assert.deepEqual(changes(snapshot,draft,"reasoning"),{version:"1", values:{"reasoning.codex":""}});
});

test("两端写入默认等级时保留版本、管理标记和清空请求", async () => {
  for (const ios of [true,false]) {
    const calls=[];
    const port={ios,postMessage(raw){const msg=JSON.parse(raw);calls.push(msg);port.onmessage({data:JSON.stringify({id:msg.id,status:200,body:"{}"})});}};
    const send=phoneTransport(port);
    const body=JSON.stringify({version:"v1",values:{"reasoning.codex":""}});
    await send("/api/settings",{method:"POST",body,headers:{"X-Lifeagent-Admin":"1"}});
    assert.equal(calls[0].headers["x-lifeagent-admin"],"1");
    assert.equal(calls[0].body,body);
  }
});

test("手机会话首屏直接浏览，按当前状态展示动态摘要，不展开搜索和筛选", async t => {
  const v = await server(t);
  const { SearchModal } = await v.ssrLoadModule("/src/components/SearchModal.tsx");
  const { useSessions } = await v.ssrLoadModule("/src/components/useSessions.ts");
  const { RUNTIME_LABEL } = await v.ssrLoadModule("/src/lib/task.ts");
  const updated_at = new Date().toISOString();
  const tasks = Object.keys(RUNTIME_LABEL).map((runtime, i) => ({
    runtime, updated_at, node: "dev", workspace: "site", id: runtime, session_id: runtime, title: "任务-" + i,
    status: ["running", "waiting_approval", "failed", "idle", "idle"][i], activity: "当前进度-" + i,
    result: i === 3 ? "最新回复" : i === 4 ? "" : "上一轮回复", error: i === 2 ? "本轮出错" : "",
  }));
  function Picker({ position, compactSessions }) {
    const sessions = useSessions(tasks, [], {}, [], { value: { groupSize: 8, compactSessions } });
    return createElement(SearchModal, { sessions, inline: true, mode: "最近", position });
  }
  const render = props => renderToStaticMarkup(createElement(Picker, props));
  const page = render({});
  assert.match(page, /aria-label="会话动态"/);
  assert.match(page, /aria-label="新建会话"/);
  assert.match(page, /aria-label="搜索会话" aria-expanded="false"/);
  assert.match(page, /aria-label="筛选会话" aria-haspopup="dialog" aria-expanded="false"/);
  assert.doesNotMatch(page, /type="search"|session-display-panel|session-filters|session-target|上一轮回复/);
  assert.equal(page.match(/class="activity-kind"/g)?.length, tasks.length);
  assert.equal(page.match(/class="activity-summary"/g)?.length, 4);
  for (const text of ["当前进度-0", "当前进度-1", "本轮出错", "最新回复", ...Object.values(RUNTIME_LABEL)]) {
    assert.ok(page.includes(text), text);
  }
  const dense = render({ compactSessions: true });
  assert.doesNotMatch(dense, /activity-summary|最新回复/);
  assert.equal(dense.match(/session-row dense/g)?.length, tasks.length);
  const restored = render({ position: { query: "任务-3", filter: "最近" } });
  assert.match(restored, /type="search".*value="任务-3"/);
  assert.match(restored, /搜正文.*搜索消息/);
  assert.match(restored, /最新回复/);
  assert.doesNotMatch(restored, /autoFocus|autofocus|本轮出错/);
  const empty = render({ position: { filter: "已隐藏", searching: true } });
  assert.match(empty, /已隐藏 · 清除筛选条件/);
  assert.match(empty, /没有匹配的会话/);
  assert.doesNotMatch(empty, /没有可选会话/);
});

test("手机会话共用项目菜单，收起时不展示其他目录或唤起键盘", async t => {
  const v = await server(t);
  const { SearchModal } = await v.ssrLoadModule("/src/components/SearchModal.tsx");
  const { useSessions } = await v.ssrLoadModule("/src/components/useSessions.ts");
  const tasks = ["小刺", "文档", "官网"].map((workspace, i) => ({
    workspace, runtime: "codex", node: "dev", id: String(i), session_id: String(i), title: "会话 " + i,
    status: "idle", updated_at: new Date(Date.now() - i * 60000).toISOString(),
  }));
  function Picker({ count, filter }) {
    const sessions = useSessions(tasks.slice(0, count), [], {}, [], { value: { groupSize: 8 } });
    return createElement(SearchModal, { sessions, inline: true, mode: filter });
  }
  const render = (count, filter = "最近") => renderToStaticMarkup(createElement(Picker, { count, filter }));
  assert.doesNotMatch(render(1), /按项目筛选/);
  assert.doesNotMatch(render(2), /aria-label="选择项目"/);
  const page = render(3);
  assert.match(page, /按项目筛选.*全部项目.*小刺.*文档.*aria-label="选择项目"[^>]*aria-haspopup="dialog" aria-expanded="false".*session-results/);
  assert.doesNotMatch(page, /<select|type="search"|工作区 官网/);
  assert.doesNotMatch(render(3, "历史"), /按项目筛选|选择项目/);
});

test("任务与审批按实际节点能力显示生效状态和恢复入口", async t => {
  const v=await server(t);
  const { ConfigForm }=await v.ssrLoadModule("/src/packages/preferences/index.tsx");
  const render=(live,pending)=>{
    const field={key:"node.max_concurrent", group:"node", kind:"limit", label:"同时运行的任务数", value:"2",live,pending};
    return renderToStaticMarkup(createElement(ConfigForm,{
      editor:{snapshot:{version:"1",fields:[field]},draft:{},review:[]},
      groups:[{id:"node",title:"任务与审批",hint:""}]}));
  };
  assert.doesNotMatch(render(true,false),/待重启|待应用|重新读取/);
  const pending=render(true,true);
  assert.match(pending,/待应用/);
  assert.match(pending,/节点尚未确认生效/);
  assert.match(pending,/重新读取/);
  assert.doesNotMatch(pending,/重启/);
  const legacy=render(undefined,true);
  assert.match(legacy,/待重启/);
  assert.doesNotMatch(legacy,/待应用/);
});

test("两端保存节点设置均使用工作台管理接口，不暴露本机升级命令",async()=>{
  for(const ios of [true,false]) {
    const calls=[];
    const port={ios,postMessage(raw){const m=JSON.parse(raw);calls.push(m);
      port.onmessage({data:JSON.stringify({id:m.id,status:200,body:"{}"})});}};
    const send=phoneTransport(port);
    const body=JSON.stringify({version:"v1",values:{"node.max_concurrent":"2","node.approval.timeout":"5m"}});
    await send("/api/settings",{method:"POST",body,headers:{"X-Lifeagent-Admin":"1"}});
    assert.equal(calls.length,1);
    assert.equal(calls[0].headers["x-lifeagent-admin"],"1");
    assert.equal(calls[0].body,body);
  }
});

test("原终端未配对、控制已关闭和旧节点分开提示，续聊命令只使用可信格式的原编号", async t => {
  const v = await server(t);
  const { readOnlyHint, agyRecoveryCommand, supports } = await v.ssrLoadModule("/src/lib/outsideControl.ts");
  const id = "11111111-1111-1111-1111-111111111111";
  const live = { runtime: "agy", state: "idle", session_id: id, cwd: "/app" };
  assert.match(readOnlyHint(live), /当前只读/);
  assert.doesNotMatch(readOnlyHint(live), /开启|关闭|未配对/);
  assert.match(readOnlyHint(live, "agy-terminal"), /连接已断开.*核对.*重复发送/);
  assert.equal(readOnlyHint(live, "agy-acp"), readOnlyHint(live));
  assert.match(readOnlyHint({ ...live, state: "needs" }, "agy-terminal"), /确认请求/);
  const unpaired = { ...live, control_reason: "unpaired" };
  assert.match(readOnlyHint(unpaired), /控制已开启.*未配对/);
  for (const row of [live, unpaired]) assert.equal(agyRecoveryCommand(row), "agy --conversation " + id);
  for (const [reason, text] of [["disabled", /已关闭/], ["workspace", /工作目录/], ["occupied", /其他进程/]]) {
    const row = { ...live, control_reason: reason };
    assert.match(readOnlyHint(row), text);
    assert.match(readOnlyHint(row, "agy-terminal"), text);
    assert.equal(agyRecoveryCommand(row), undefined);
  }
  const paired = { ...live, control: { channel: "agy-terminal", features: ["terminal"] } };
  assert.equal(supports(paired.control, "terminal"), true);
  assert.equal(supports(paired.control, "queue"), false);
  assert.equal(readOnlyHint(paired), undefined);
  for (const change of [{ state: "stopped" }, { state: "needs" }, { runtime: "codex" }, { runtime: "claude-code" },
    { cwd: "" }, { session_id: "-c" }, { session_id: id + " && echo" }, { control: { channel: "agy-acp" } }, paired]) {
    assert.equal(agyRecoveryCommand({ ...unpaired, ...change }), undefined);
  }
});
