import test from "node:test";
import assert from "node:assert/strict";
import { turnProgress } from "../src/packages/topics/progress.ts";

test("only this turn's assistant text, safe tool labels and partial answer are visible", () => {
  const events = [{type:"text", payload:{text:"expired"}}, {type:"state", payload:{text:"running"}}];
  assert.equal(turnProgress(events).text, "");
  events.push({type:"text", payload:{text:"先看看\n```xiaoci\nsecret"}}, {type:"tool",payload:{tool:"commandExecution",input:"secret"}}, {type:"tool",payload:{tool:"webSearch"}}, {type:"thinking",payload:{text:"secret"}});
  assert.deepEqual(turnProgress(events), {text:"先看看", label:"正在查阅网页", count:2});
  assert.deepEqual(turnProgress(events, "答案"), {text:"答案", label:"正在回答", count:2});
  events.push({type:"result", payload:{text:"最终答案"}});
  assert.equal(turnProgress(events).text,"");
  assert.equal(turnProgress(events).count,0);
});
