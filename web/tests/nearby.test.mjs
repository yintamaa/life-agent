import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesNearbyCode, personalMethod, samePersonalHub, newPersonalPeer } from "../../pkg/pairpanel/panel.js";

test("a selected Hub accepts only its own direct pairing code and port", () => {
  const lan = "https://192.168.1.8:32160";
  assert.ok(matchesNearbyCode("gO08-803n qk8n", lan));
  assert.ok(matchesNearbyCode("H230173NQK8N", "https://100.64.12.1:32167"));
  for (const code of ["", "ABCDEF", "123456789", "G008813NQK8N", "G008903NQK8N",
    "H230173NQK8N", "G00880ZZZZZZ", "life-agent:pair:3:xx"]) {
    assert.equal(matchesNearbyCode(code, lan), false, code);
  }
});

test("ongoing Tailscale visibility does not authorize a label, a LAN code, or another source", () => {
  const origin = "https://100.64.12.1:32167";
  const code = "H230173NQK8N";
  assert.equal(matchesNearbyCode("ABCDEF", origin), false);
  assert.equal(matchesNearbyCode("G008803NQK8N", origin), false);
  assert.equal(matchesNearbyCode(code, origin), true);
  assert.equal(matchesNearbyCode(code, "https://100.64.12.2:32167"), false);
});

test("a personal Hub requires a local method and the same fresh target", () => {
  const row = { ID: "key", Address: "https://100.64.12.1:32167", Path: "tailscale",
    Display: "书房", Machine: "Mac", Device: "a".repeat(64), Pin: "1".repeat(64), Method: "personal" };
  assert.ok(personalMethod(row) && samePersonalHub({ ...row }, row));
  assert.equal(samePersonalHub(row, null), false);
  for (const [key, value] of Object.entries({ ID: "new", Address: row.Address + "0", Path: "lan",
    Display: "another", Machine: "laptop", Device: "b".repeat(64), Pin: "2".repeat(64), Method: "personal-legacy" })) {
    assert.equal(samePersonalHub({ ...row, [key]: value }, row), false, key);
  }
  for (const changed of [{ Method: "" }, { Device: "" }, { Path: "relay" }, { Path: "lan" },
    { Pin: "" }, { Pin: "broken" }, { Method: "personal-legacy" }]) {
    assert.equal(personalMethod({ ...row, ...changed }), false);
  }
  const legacy = { ...row, Method: "personal-legacy", Pin: undefined };
  assert.ok(personalMethod(legacy));
  assert.equal(samePersonalHub(legacy, row), false);
});

test("a new personal pairing is reported only for the selected, newly saved Hub", () => {
  const target = "https://100.64.12.1:32167";
  const hub = { ID: "new", Address: target };
  assert.ok(newPersonalPeer({ Peers: [hub] }, {}, target));
  assert.ok(newPersonalPeer({ Peers: [{ ID: "new", Routes: { Tailscale: target } }] }, {}, target));
  assert.equal(newPersonalPeer({ Requests: [hub] }, {}, target), false);
  assert.equal(newPersonalPeer({ Peers: [hub] }, { Peers: [hub] }, target), false);
  assert.equal(newPersonalPeer({ Peers: [hub] }, {}, target + "0"), false);
  assert.equal(newPersonalPeer({ Peers: [hub, { ...hub, ID: "second" }] }, {}, target), false);
});
