import test from "node:test";
import assert from "node:assert/strict";
import { shortcuts, webOrigin, workspaceNote, workspaceNoteKey } from "../src/packages/workspaces/links.ts";
import { phoneWorkspaces } from "../src/packages/phone/index.ts";

test("browser workspaces keep origins only, never invitations, credentials or direct phone endpoints", () => {
  assert.equal(webOrigin(" https://studio.test:443/#/today "), "https://studio.test");
  assert.equal(webOrigin("http://[::1]:7788/"), "http://[::1]:7788");
  assert.equal(webOrigin("http://localhost:7788"), "http://localhost:7788");
  for (const value of ["life-agent:pair:3:code", "javascript:alert(1)", "http://10.0.0.2", "https://user@studio.test",
    "https://studio.test:32160", "https://studio.test:32191", "https://studio.test/?auth=x",
    "https://studio.test/#/session?id=z", "https://studio.test/invite", "https://studio.test\\@other.test"]) {
    assert.equal(webOrigin(value), undefined, value);
  }
  const json = JSON.stringify([null, {origin:"http://127.0.0.1"}, {origin:"data:text/javascript,1"},
    {origin:"https://studio.test/#/today",name:"Studio",token:"discard"}, {origin:"https://STUDIO.test"}]);
  assert.deepEqual(shortcuts(json, "http://127.0.0.1"), [{origin:"https://studio.test",name:"Studio"}]);
});

test("workspace notes follow one local Hub, never an address, invite or machine name", () => {
  for (const invalid of [undefined, 7, "Mac mini", "http://localhost:7788", "a".repeat(64), "z".repeat(32)]) {
    assert.equal(workspaceNoteKey(invalid), undefined);
  }
  assert.notEqual(workspaceNoteKey("a".repeat(32)), workspaceNoteKey("b".repeat(32)));
  assert.equal(workspaceNote("  书房  "), "书房");
  assert.equal(workspaceNote("🍋".repeat(48)), "🍋".repeat(48));
  for (const invalid of [{}, "x".repeat(49), "a\u202eb", "a\nb", "a\u2028b", "a\ufffdb"]) {
    assert.equal(workspaceNote(invalid), "");
  }
  assert.deepEqual(shortcuts('[{"origin":"https://other.test","name":"A\\u202eB"}]', "https://self.test"),
    [{origin:"https://other.test",name:"other.test"}]);
});

test("older shells and ordinary browsers do not get native workspace links", t => {
  const before = Object.getOwnPropertyDescriptors(globalThis);
  const setup = (name, value) => {
    Object.defineProperty(globalThis, name, {value, configurable:true});
    t.after(() => before[name] ? Object.defineProperty(globalThis,name,before[name]) : delete globalThis[name]);
  };
  const nav = {userAgent:"LifeAgentMenu/1 LifeAgentSwitch/1"};
  setup("window", {});
  setup("navigator", nav);
  assert.equal(phoneWorkspaces(), undefined);
  window.LifeAgentPair = {};
  assert.equal(phoneWorkspaces(), "life-agent://phone/workspaces");
  for (const ua of ["LifeAgentMenu/1", "LifeAgentSwitch/1", "LifeAgentMenu/1 LifeAgentSwitch/12"]) {
    nav.userAgent = ua;
    assert.equal(phoneWorkspaces(), undefined);
  }
});
