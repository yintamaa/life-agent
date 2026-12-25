import { test } from "node:test";
import assert from "node:assert/strict";
import { compactPath, matchesSelection, onlyWorkspace, projectName, workspaceChoices, workspaceKey } from "../src/packages/workspace-picker/choices.ts";

const project = {name: "app", path: "/work/app", worktree: true};
const home = {name: "home", online: true, info: {workspaces: [project]}};
const desk = {name: "desk", online: true, info: {workspaces: [{...project, path: "/docs/app", worktree: false}]}};

test("same project labels are scoped to computers and do not silently default", () => {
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
