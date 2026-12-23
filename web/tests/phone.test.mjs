import test from "node:test";
import assert from "node:assert/strict";
import {phoneMenu, phoneSettings, phoneTransport, pairedPhone, request, resetPhoneMenuOnLoad, syncPhoneAppearance, syncPhoneConnection} from "../src/packages/phone/index.ts";
import {fitKeyboard} from "../src/packages/phone/keyboard.ts";

function install(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {value, configurable: true});
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

test("re-pairing cannot strand a new phone document in More with no Back entry", t => {
  const history = {
    state: {morePages:true, workbenchTab:"sessions", sessionPicker:42},
    replaceState(...args) {
      assert.deepEqual(args, [null, ""]); // keep the URL, no extra Back entry
      this.state = args[0];
    },
  };
  install(t, "window", {history});
  resetPhoneMenuOnLoad();
  assert.equal(history.state.morePages, true);
  for (const ios of [false, true]) {
    window.LifeAgentPair = {ios};
    history.state = {morePages:true, workbenchTab:"sessions", sessionPicker:42};
    resetPhoneMenuOnLoad();
    assert.equal(history.state, null);
    resetPhoneMenuOnLoad();
    const other = {settingsFrom:"#/today"};
    history.state = other;
    resetPhoneMenuOnLoad();
    assert.equal(history.state, other);
  }
});

test("only a compatible paired host receives status, leaving the recovery link in older clients", t => {
  const ua = { userAgent: "LifeAgentSettings/1 LifeAgentMenu/1" };
  const values = [];
  install(t, "navigator", ua);
  install(t, "window", {});
  assert.equal(syncPhoneConnection(true), false);
  window.LifeAgentPair = {postMessage: data => values.push(data)};
  assert.equal(syncPhoneConnection(true), false);
  ua.userAgent += " LifeAgentRecovery/1";
  for (const ios of [true, false]) {
    window.LifeAgentPair.ios = ios;
    assert.equal(syncPhoneConnection(true), true);
    assert.equal(syncPhoneConnection(false), true);
  }
  assert.deepEqual(values, Array(2).fill(['{"workspace":"offline"}','{"workspace":"online"}']).flat());
  window.LifeAgentPair.postMessage = () => { throw new Error("port down"); };
  assert.equal(syncPhoneConnection(true), false);
});

test("only a paired shell with native actions receives appearance and menu readiness", t => {
  const ua = { userAgent: "Browser" };
  const values = [], root = {dataset:{mode:"dark", appearance:"auto"}};
  let update;
  install(t, "navigator", ua);
  install(t, "window", {});
  install(t, "document", { documentElement:root });
  install(t, "MutationObserver", class {
    constructor(fn) { update = fn; }
    observe(element, options) {
      assert.equal(element, root);
      assert.deepEqual(options.attributeFilter, ["data-mode","data-appearance"]);
    }
    disconnect() { update = undefined; }
  });
  assert.equal(phoneSettings(), undefined);
  ua.userAgent = "LifeAgentSettings/1 LifeAgentMenu/1";
  assert.equal(phoneMenu(), false);
  window.LifeAgentPair = {postMessage: data => values.push(JSON.parse(data))};
  ua.userAgent = "LifeAgentSettings/1";
  assert.equal(syncPhoneAppearance(), undefined);
  assert.equal(phoneSettings(), "life-agent://phone/settings");
  ua.userAgent += " LifeAgentMenu/1";
  assert.equal(phoneMenu(), true);
  const stop = syncPhoneAppearance();
  root.dataset.mode = "light";
  update();
  window.LifeAgentPair.ios = true;
  update();
  root.dataset.appearance = root.dataset.mode = "dark";
  update();
  stop();
  assert.equal(update, undefined);
  assert.deepEqual(values, ["dark","light","auto","dark"].map(appearance => ({appearance})));
});

test("mobile keyboard tracks Android and WebKit resizing without hiding navigation on zoom or rotation", t => {
  const view = Object.assign(new EventTarget(), {height:740, scale:1});
  const win = Object.assign(new EventTarget(), {innerHeight:740, innerWidth:360, visualViewport:view});
  const attrs = new Set(), props = new Map();
  let focus = false;
  install(t, "window", win);
  install(t, "matchMedia", () => ({matches:true}));
  install(t, "document", {activeElement:{matches:() => focus}, documentElement:{
    hasAttribute:key=>attrs.has(key), removeAttribute:key=>attrs.delete(key),
    toggleAttribute:(key,on)=>on ? attrs.add(key) : attrs.delete(key),
    style:{setProperty:(k,v)=>props.set(k,v),removeProperty:k=>props.delete(k)},
  }});
  const stop = fitKeyboard();
  const resize = height => { view.height = height; view.dispatchEvent(new Event("resize")); };
  resize(650);
  assert.equal(attrs.size, 0);
  focus = true;
  resize(400);
  assert.equal(props.get("--keyboard-height"), "400px");
  view.scale = 1.5;
  resize(350);
  assert.equal(attrs.size, 0);
  view.scale = 1;
  win.innerHeight = 390;
  resize(390);
  assert(attrs.has("data-keyboard"));
  win.innerHeight = 740;
  resize(740);
  assert.equal(attrs.size, 0);
  win.innerWidth = 740;
  win.innerHeight = 360;
  resize(360);
  assert.equal(props.size, 0);
  resize(205);
  assert(attrs.has("data-keyboard"));
  stop();
  resize(190);
  assert.equal(attrs.size, 0);
  assert.equal(props.size, 0);
});

test("ordinary browsers keep fetch, paired requests preserve the operation ID and response", async () => {
  assert.equal(pairedPhone(), false);
  assert.equal(await (await request("data:text/plain,desktop")).text(), "desktop");
  const messages = [];
  const port = { postMessage: data => messages.push(JSON.parse(data)) };
  const send = phoneTransport(port);
  const a = send("/api/tasks", {method:"POST", headers:{"Idempotency-Key":"one"}, body:"{}"});
  const b = send("/api/templates/1", {method:"DELETE"});
  assert.equal(messages[0].headers["idempotency-key"], "one");
  assert.notEqual(messages[0].id, messages[1].id);
  port.onmessage({data:JSON.stringify({id:messages[1].id, status:204})});
  port.onmessage({data:JSON.stringify({id:messages[0].id, status:409, body:'{"error":"retry"}'})});
  assert.equal((await b).status, 204);
  const reply = await a;
  assert.equal(reply.status, 409);
  assert.deepEqual(await reply.json(), {error:"retry"});
});

test("files keep exact bytes, invalid requests stay on the phone and cancellation ignores late replies", async () => {
  let calls = 0;
  const port = { postMessage(data) {
    const r = JSON.parse(data);
    calls++;
    if (r.binary) {
      assert.equal(r.body, "AP8Q");
      assert.equal(r.headers["x-lifeagent-fingerprint"], "ack");
      port.onmessage({data:JSON.stringify({id:r.id, status:200, body:"ok"})});
    }
  }};
  const send = phoneTransport(port);
  const r = await send("/api/conversations/1/attachment", {method:"POST",
    headers:{"X-Lifeagent-Fingerprint":"ack"}, body:new Blob([new Uint8Array([0,255,16])])});
  assert.equal(await r.text(), "ok");
  await assert.rejects(send("https://other.example/api/tasks", {method:"POST"}));
  await assert.rejects(send("/api/tasks", {method:"GET"}));
  const controller = new AbortController();
  const pending = send("/api/templates", {method:"PUT", signal:controller.signal});
  controller.abort();
  await assert.rejects(pending, {name:"AbortError"});
  port.onmessage({data:JSON.stringify({id:2,status:200})});
  await assert.rejects(send("/api/tasks", {method:"PUT", signal:controller.signal}), {name:"AbortError"});
  assert.equal(calls, 2);
});
