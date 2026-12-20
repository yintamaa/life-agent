import test from "node:test";
import assert from "node:assert/strict";
import {phoneTransport, pairedPhone, request} from "../src/packages/phone/index.ts";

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
