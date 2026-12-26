import { test } from "node:test";
import assert from "node:assert/strict";
import { compactPath, defaultWorkspace, matchesSelection, onlyWorkspace, projectName, workspaceChoices, workspaceIdentity, workspaceKey, workspacePreference } from "../src/packages/workspace-picker/choices.ts";
import { draftStorage } from "../src/packages/phone/draftStorage.ts";

const project = {name: "app", path: "/work/app", worktree: true};
const home = {name: "home", online: true, info: {workspaces: [project]}};
const desk = {name: "desk", online: true, info: {workspaces: [{...project, path: "/docs/app", worktree: false}]}};

test("handoffs still require a unique destination, including computers without projects", () => {
  const candidates = workspaceChoices([home, desk]);
  assert.deepEqual(candidates.map(c => c.key), [workspaceKey("home","app"), workspaceKey("desk","app")]);
  assert.equal(onlyWorkspace([home, desk]), undefined);
  assert.equal(onlyWorkspace([home, {...desk, info: {workspaces: []}}]), undefined);
  assert.equal(onlyWorkspace([desk, home]), undefined);
  assert.equal(onlyWorkspace([home]).key, candidates[0].key);
  assert.equal(onlyWorkspace([{...home,online:false}, desk]), undefined);
  assert.deepEqual(workspaceChoices([{...home,online:false}, desk]), [candidates[1]]);
  assert.deepEqual(workspaceChoices([{...desk,info:{}}, {...home,info:{workspaces:null}}]), []);
});

test("a fresh session selects an online project, preferring a usable tool and skipping pending folders", () => {
  const offline = {...desk,online:false};
  const pending = {name:"new",online:true,workspace_restart:true,pending_workspaces:[project]};
  const choose = nodes => defaultWorkspace(workspaceChoices(nodes), null, c => c.node === desk);
  assert.equal(choose([home, desk]).node, desk);
  assert.equal(choose([offline, home]).node, home);
  assert.equal(choose([pending, home]).node, home);
  assert.equal(choose([pending, offline]), undefined);
  assert.equal(choose([]), undefined);
});

test("the last workspace wins across reordering only if computer, name, path and checkout mode still match", () => {
  const last = workspaceIdentity(home.name, project);
  const choose = (...nodes) => defaultWorkspace(workspaceChoices(nodes), last, () => true);
  assert.equal(choose(desk,home).node,home);
  assert.equal(choose(home,desk).node,home);
  assert.equal(choose(desk,{...home,online:false}).node,desk);
  assert.equal(choose(desk,{...home,name:"another"}).node,desk);
  for (const diff of [{path:"/changed"}, {worktree:false}, {name:"new"}]) {
    assert.equal(choose(desk,{...home,info:{workspaces:[{...project,...diff}]}}).node,desk);
  }
  assert.equal(choose(desk,{...home,info:{},workspace_restart:true,pending_workspaces:[project]}).node,desk);
  assert.equal(choose(desk,home).node,home);
});

test("a preference survives reopening without draft text, and blocked storage stays usable in memory", () => {
  const values = new Map();
  const open = () => workspacePreference("ws", () => ({
    getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v),
  }));
  const first = open();
  assert.equal(first.read(), null);
  first.save("home", {...project, extra:"not stored"});
  assert.equal(open().read(), workspaceIdentity("home",project));
  open().save("desk",project);
  assert.equal(first.read(), workspaceIdentity("desk",project));
  const blocked = workspacePreference("ws", () => { throw Error("blocked"); });
  assert.equal(blocked.read(), null);
  blocked.save("home",project);
  assert.equal(blocked.read(), workspaceIdentity("home",project));
  assert.equal(open().read(), workspaceIdentity("desk",project));
});

test("a new pairing cannot inherit the last workspace or receive a delayed write from the old page", t => {
  const original = globalThis.window;
  const values = new Map();
  globalThis.window = {localStorage:{getItem:k=>values.get(k) ?? null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}};
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  const open = revision => workspacePreference("ws",draftStorage("ws", revision));
  const old = open("1");
  old.save("home",project);
  assert.equal(open("1").read(),workspaceIdentity("home",project));
  const next = open("2");
  assert.equal(next.read(),null);
  next.save("desk",project);
  old.save("home",project);
  assert.equal(next.read(),workspaceIdentity("desk",project));
});

test("a draft cannot follow a changed path or a different checkout mode", () => {
  const [c] = workspaceChoices([home]);
  assert(matchesSelection(c,project.path,"true"));
  assert(matchesSelection(c,project.path,"")); // legacy draft
  assert(!matchesSelection(c,"/other/app","true"));
  assert(!matchesSelection(c,project.path,"false"));
  assert(!matchesSelection(undefined,project.path,"true"));
});

test("suggest a free name for another checkout, reuse the exact registration", () => {
  const projects = [project,{...project,name:"app-2",path:"/other"}];
  assert.equal(projectName({...project,path:"/third"}, projects), "app-3");
  assert.equal(projectName({...project,worktree:false}, projects), "app-3");
  assert.equal(projectName({...project,path:"/other"}, projects), "app-2");
});

test("a pending folder can hold a draft but cannot supply a default", () => {
  const status = {name:"local",online:true,workspace_restart:true,pending_workspaces:[project]};
  assert.equal(onlyWorkspace([status]),undefined);
  assert.equal(workspaceChoices([status])[0].pending,true);
  assert.deepEqual(workspaceChoices([{...status,workspace_restart:false}]),[]);
  const ready = workspaceChoices([{...status,info:home.info}]);
  assert.equal(ready.length,1);
  assert.equal(ready[0].pending,false);
});

test("shorten long paths without displaying the private Hub identifier as a project name", () => {
  assert.equal(compactPath("/dev/demo"),"/dev/demo");
  const id = "x".repeat(64);
  assert.equal(compactPath("/work/hubs/"+id+"/projects"),"…/projects");
  assert.equal(compactPath("D:\\hubs\\"+id+"\\projects\\Demo"),"…\\projects\\Demo");
});
