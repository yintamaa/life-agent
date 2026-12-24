import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesNearbyCode } from "../../pkg/pairpanel/panel.js";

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
