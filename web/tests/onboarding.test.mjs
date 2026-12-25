import test from "node:test";
import assert from "node:assert/strict";
import {channelSummary, inspectAgent, inspectChannels, workspaceNotice} from "../src/packages/onboarding/checks.ts";

test("only tools on an online device with its own workspace are usable", () => {
  const here = {online:true, info:{workspaces:[{name:"project"}], runtimes:[{name:"codex", error:"missing"}]}};
  const tool = {online:true, info:{workspaces:[], runtimes:[{name:"agy"}]}};
  assert.equal(inspectAgent([]).state, "empty");
  assert.equal(inspectAgent([{...here, online:false}]).state, "offline");
  assert.equal(inspectAgent([tool]).state, "workspace");
  assert.equal(inspectAgent([here, tool]).state, "runtime");
  const connected = {...here, info:{...here.info, runtimes:[{name:"codex"}]}};
  assert.deepEqual(inspectAgent([connected, connected, tool]), {state:"ready", tools:["codex"]});
});

test("channels still connecting do not inflate connected count", () => {
  assert.deepEqual(inspectChannels(["ok","disabled","error","connecting"].map(state=>({state}))),
    {connected:1,failed:1,total:3,login:0,inactive:1});
  const summary = sources => channelSummary(inspectChannels(sources));
  assert.match(summary([]), /未配置.*飞书.*恢复/);
  assert.match(summary([{state:"disabled"}]), /已停用.*历史/);
  assert.match(summary([{state:"connecting"}]), /等待连接/);
  assert.match(summary([{state:"error",can_login:true}]), /待登录/);
  assert.match(summary([{state:"error"}]), /异常/);
  assert.match(summary([{state:"ok"}]), /已连接 1 个/);
});

test("只有用户选中的任务出现在指南里，检查中不要求改配置", async t => {
  const {createServer} = await import("vite");
  const {createElement} = await import("react");
  const {renderToStaticMarkup} = await import("react-dom/server");
  const server = await createServer({configFile:false,server:{middlewareMode:true,hmr:false},esbuild:{jsx:"automatic"},appType:"custom"});
  try {
    const {HubPathList, DeskActions, PairingURL} = await server.ssrLoadModule("/src/packages/desk/index.tsx");
    const pairing = "#/settings?section=pairing";
    const actions = href => renderToStaticMarkup(
      createElement(PairingURL.Provider, {value:href}, createElement(DeskActions)));
    assert.match(actions(pairing), /class="desk-pair" href="#\/settings\?section=pairing"/);
    assert.doesNotMatch(actions(pairing), /target=|aria-haspopup=|<dialog/);
    assert.doesNotMatch(actions(undefined), /desk-pair/);
    const paths = renderToStaticMarkup(createElement(HubPathList,{checks:[
      {Kind:"lan",State:"online",LatencyMS:8}, {Kind:"tailscale",State:"offline"}, {Kind:"relay",State:"unconfigured"}
    ]}));
    assert.match(paths,/局域网.*可用 · 8 ms.*Tailscale.*不可达.*公网中继.*未配置/);
    assert.doesNotMatch(paths,/使用中|允许配对/);
    const {Setup,StartHere} = await server.ssrLoadModule("/src/packages/onboarding/index.tsx");
    const links = {downloads:"https://yintamaa.github.io/moki-xiaoci/",step:id=>"#/"+id,toolName:id=>id,settings:"#/settings",guide:"guide"};
    const screen = (selected, phone = "#/settings?section=pairing") =>
      renderToStaticMarkup(createElement(Setup,{selected,links:{...links,phone,pair:phone},probes:{}}));
    const phoneHome = renderToStaticMarkup(createElement(StartHere,{links:{agent:"#/agent",phone:"",personal:"#/personal"}}));
    assert.doesNotMatch(phoneHome, /在手机上用/);
    assert.match(phoneHome, /直接用待办/);
    const paired = renderToStaticMarkup(createElement(Setup,{paired:true,links,probes:{}}));
    assert.doesNotMatch(paired, /手机安装指南|在手机上用|在本机只读/);
    assert.match(paired, /在电脑上只读查看/);
    assert.match(screen(null), /你想做什么/);
    assert.match(screen("agent"), /正在检查可用的工具/);
    assert.doesNotMatch(screen("agent"), /config.yaml|T3 Code|连接项目.command|在手机上用/);
    assert.match(screen("phone"), /手机浏览器/);
    assert.match(screen("phone"), /手机安装指南/);
    assert.match(screen("phone"), /未配对时在 App 欢迎页点「检查更新」.*更多 → 手机设置/);
    assert.match(screen("phone"), /Android 0\.4\.2.*在小刺中下载.*系统确认安装/);
    assert.match(screen("phone"), /href="https:\/\/yintamaa\.github\.io\/moki-xiaoci\/".*下载 Android App/);
    assert.match(screen("phone"), /0\.6\.3.*无法检查更新.*覆盖安装.*不要先卸载/);
    assert.match(screen("phone"), /iOS 0\.2\.2.*源码版本.*Xcode/);
    assert.doesNotMatch(screen("phone"), /life-agent:\/\/phone|\.apk"/);
    const first = screen("phone").split("<details")[0];
    assert.match(first, /同一 Tailscale 账号.*确认连接.*无需回到电脑/);
    assert.match(first, /扫码或输入 12 位配对码/);
    assert.match(first, /局域网、Tailscale 和已配置的公网中继/);
    assert.match(first, /跨网连接.*扫码或粘贴完整邀请.*同一默认中继.*9 位匹配码/);
    assert.match(first, /8 位数字.*允许配对/);
    assert.match(first, /手机设置 → 连接状态/);
    assert.match(first, /打开设备配对/);
    assert.match(first, /href="#\/settings\?section=pairing">/);
    const remote = screen("phone", "");
    assert.doesNotMatch(remote, /section=pairing|打开设备配对/);
    assert.match(remote, /运行工作台的电脑/);
    assert.doesNotMatch(first, /HTTPS|访问令牌|离线体验|工作台地址/);
    assert.doesNotMatch(screen("phone"), /T3 Code|连接项目.command|节点/);
    assert.match(screen("history"), /T3 Code/);
    const platform = t.mock.getter(navigator, "platform", () => "Win32");
    const history = screen("history");
    assert.match(history, /<details open=""><summary>Windows · PowerShell/);
    platform.mock.mockImplementation(() => "MacIntel");
    assert.match(screen("history"), /<details open=""><summary>macOS \/ Linux/);
    assert.match(history, /PowerShell.*\.\\bin\\lifeagent\.exe t3 --project/);
    assert.match(history, /\.\\bin\\lifeagent\.exe trae doctor/);
    assert.match(history, /\.\\bin\\lifeagent\.exe trae --root .*离线副本目录/);
    assert.match(history, /macOS \/ Linux.*\.\/bin\/lifeagent t3 --project/);
  } finally {
    await server.close();
  }
});

test("没有电脑、离线、缺项目和工具未就绪时给出不同的下一步", () => {
  assert.equal(workspaceNotice([]).label, "未连接电脑");
  assert.equal(workspaceNotice([{online:false}]).label, "电脑离线");
  assert.equal(workspaceNotice([{online:true,info:{workspaces:[]}}]).label, "未添加项目");
  const info = {workspaces:[{name:"repo"}],runtimes:[{name:"codex",error:"needs login"}]};
  assert.match(workspaceNotice([{online:true,info}]).hint,/管理工具/);
  info.runtimes.push({name:"claude-code"});
  assert.equal(inspectAgent([{online:true,info}]).tools.join(","),"claude-code");
  assert.doesNotMatch(workspaceNotice([{online:true,info}]).hint,/重新连接/);
});
