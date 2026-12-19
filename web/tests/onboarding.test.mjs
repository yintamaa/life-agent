import test from "node:test";
import assert from "node:assert/strict";
import {inspectAgent, inspectChannels} from "../src/packages/onboarding/checks.ts";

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
    {connected:1,failed:1,total:3});
});
