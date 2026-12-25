import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runtimeRows, inProject } from "../src/packages/runtime-picker/choices.ts";
import { inspectAgent } from "../src/packages/onboarding/checks.ts";
import { phoneTransport } from "../src/packages/phone/index.ts";

const target = {
  node: "local", workspace: "repo", local: true,
  runtimes: [{name:"codex"}, {name:"t3", main_turns:true, workspaces:["other"]}],
  tools: [
    {name:"t3",state:"detected",keys:{repo:"first",other:"second"}},
    {name:"traecli",state:"wrong_cli"},
    {name:"agy",state:"disabled"},
    {name:"claude-code",state:"missing"},
  ],
};

test("项目授权在新建会话、主对话和接入指南里一致，切换项目不继承", () => {
  const rows = runtimeRows(target);
  assert.deepEqual(rows.map(row => row.state),["ready","detected","wrong_cli","disabled","missing"]);
  assert.equal(rows[1].key,"first");
  assert.equal(rows[1].granted,false);
  assert.equal(inProject(target.runtimes[1],"repo"),false);
  assert.equal(runtimeRows({...target,local:false})[1].detail,"请在电脑启用");
  const other = {...target,workspace:"other"};
  assert.equal(runtimeRows(other)[1].granted,true);
  assert.deepEqual(runtimeRows(other,["codex","t3"]).filter(row=>row.available).map(row=>row.name),["codex","t3"]);
  assert.deepEqual(inspectAgent([{online:true,info:{runtimes:target.runtimes,workspaces:[{name:"repo"}]}}]).tools,["codex"]);
});

test("兼容旧节点，主对话只接受服务器声明的可用项", () => {
  const legacy = {node:"old",workspace:"repo",runtimes:[{name:"codex"},{name:"t3"},{name:"traecli",error:"missing"}]};
  assert.deepEqual(runtimeRows(legacy,["codex"]).map(row=>row.state),["ready","unsupported","failed"]);
  assert.equal(runtimeRows(legacy)[1].available,true);
  assert.equal(runtimeRows({...legacy,workspace:""})[0].available,false);
  assert.equal(runtimeRows({...legacy,runtimes:null,tools:null},["codex"])[0].available,true);
  assert.equal(runtimeRows({...target,runtimes:null,workspace:""},[]).some(row=>row.available),false);
});

test("没有可用工具时仍能进入工具选择器，设置展示失败原因且不触发调用", async context => {
  const server = await createServer({configFile:false,envFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},esbuild:{jsx:"automatic"},appType:"custom"});
  context.after(() => server.close());
  const {RuntimePicker} = await server.ssrLoadModule("/src/packages/runtime-picker/index.tsx");
  const {ChoiceMenu} = await server.ssrLoadModule("/src/packages/model-picker/index.tsx");
  const {ActionDialog} = await server.ssrLoadModule("/src/packages/controls/index.tsx");
  const props = {Menu:ChoiceMenu,Dialog:ActionDialog,target:{...target,runtimes:[]},value:"t3",
    change:assert.fail,onSelect:assert.fail,nameOf:name=>name,guidance:()=>null};
  const picker = renderToStaticMarkup(createElement(RuntimePicker,props));
  assert.match(picker,/运行工具，管理运行工具/);
  assert.doesNotMatch(picker,/disabled/);
  const settings = renderToStaticMarkup(createElement(RuntimePicker,{...props,manage:true}));
  for (const text of ["可启用","命令不匹配","配置已关闭","未找到命令"]) assert.match(settings,new RegExp(text));
  assert.doesNotMatch(settings,/first|second/);
  let menu;
  const populated = {...target, runtimes:[...target.runtimes,{name:"agy",error:"needs login"}]};
  renderToStaticMarkup(createElement(RuntimePicker,{...props,target:populated,value:"codex",Menu:props => {menu=props;return null;}}));
  assert.deepEqual(menu.choices.map(row=>row.value),["codex"]);
  assert.equal(menu.action.label,"管理运行工具");
  const detail = renderToStaticMarkup(createElement(RuntimePicker,{...props,target:populated,manage:true}));
  assert.match(detail,/检测失败/);
  assert.match(detail,/未找到命令/);
  assert.doesNotMatch(detail,/first|second/);
});

for (const ios of [false,true]) {
  test(`${ios ? "iOS" : "Android"} 配对通道保留授权头，失败后仅按用户操作重试`, async () => {
    const calls = [];
    const port = {ios,postMessage(raw) {
      const request = JSON.parse(raw);
      calls.push(request);
      port.onmessage({data:JSON.stringify({id:request.id,status:calls.length === 1 ? 403 : 200,body:"{}"})});
    }};
    const send = phoneTransport(port);
    const body = JSON.stringify({node:"local",workspace:"repo",runtime:"t3",action:"enable",key:"first"});
    const change = () => send("/api/nodes/tools",{method:"POST",headers:{"X-Lifeagent-Admin":"1"},body});
    assert.equal((await change()).status,403);
    assert.equal(calls.length,1);
    assert.equal((await change()).status,200);
    assert.equal(calls[1].headers["x-lifeagent-admin"],"1");
    assert.equal(calls[1].body,body);
  });
}

test("only the selected computer and the exact project can directly enable a detected tool", () => {
  const remote = {...target, local:false, choose_tool:true};
  const selectable = t => runtimeRows(t).filter(row => row.selectable).map(row => row.name);
  assert.deepEqual(selectable(remote),["t3"]);
  assert.deepEqual(selectable({...remote,workspace:"other"}),[]);
  assert.deepEqual(selectable({...remote,workspace:"new"}),[]);
  assert.deepEqual(selectable({...remote,choose_tool:false}),[]);
  assert.deepEqual(selectable({...remote,tools:remote.tools.map(t => ({...t,state:"disabled"}))}),[]);
  assert.equal(runtimeRows(remote).find(r => r.name === "t3").available,false);
});
