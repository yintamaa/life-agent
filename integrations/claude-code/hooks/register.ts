import type { EngineInterface, Register } from "claude-code";

// Active turn tracking and abort adapted from nwverse/persona adb7866e8a,
// integrations/claude-code-plugin/hooks/register.ts. See ../LICENSE.
type ActiveTurn = { session: string; turnId: string };

// Installed locally or loaded via --plugin-dir. Neither approvals nor forwarded messages
// are ever handled here. Recheck the session after every long poll (/clear).
async function receive($: EngineInterface, current: () => boolean, active: () => ActiveTurn | undefined) {
  const dir = await $.env.get("CLAUDE_CONFIG_DIR") || (await $.env.get("HOME")) + "/.claude";
  while (current()) {
    try {
      const session = await $.session.id();
      if (!/^[a-fA-F0-9-]{8,64}$/.test(session)) return;
      const post = (op: string, body: object) => $.http.fetch("http://localhost/owner/" + op, {
        method: "POST", socketPath: dir + "/life-agent/" + session + ".sock",
        headers: { "content-type": "application/json" }, timeoutMs: 5500,
        body: JSON.stringify({ session, ...body }),
      });
      const turn = active();
      const reply = await post("poll", { turn: turn?.session === session ? turn.turnId : "" });
      if (!current()) return;
      if (reply.status === 204) continue;
      if (reply.status === 200) {
        const m = JSON.parse(reply.text);
        if (m.session !== session || session !== await $.session.id() || !current()) continue;
        let accepted = false;
        if (m.turn) {
          // A delayed Stop must never interrupt a successor turn or a subagent.
          if (m.expires > await $.clock.now() && current() && active() === turn &&
              turn?.session === session && turn.turnId === m.turn) {
            try {
              await $.turn.abort({ turnId: turn.turnId });
              accepted = true;
            } catch { /* Report rejection; do not inject a stop message. */ }
          }
        } else if (typeof m.text === "string" && m.text.trim() && !m.text.trim().startsWith("/") &&
            m.expires > await $.clock.now()) {
          const result = await $.prompt.submit({ text: m.text, asUser: true });
          accepted = result.drop === undefined;
        }
        await post("ack", { id: m.id, accepted });
        continue;
      }
    } catch { /* No node, detached or no ack. Never replay a submission. */ }
    await new Promise<void>((resolve) => { $.clock.after(2000, resolve); });
  }
}

export const register: Register = on => {
  let generation = 0;
  let activeTurn: ActiveTurn | undefined;
  on("turn.start", async ($, e, next) => {
    if (e.agentId === undefined) {
      const session = await $.session.id().catch(() => "");
      activeTurn = { session, turnId: e.turnId };
    }
    return next(e);
  });
  on("turn.complete", (_$, e, next) => {
    if (e.agentId === undefined && activeTurn?.turnId === e.turnId) activeTurn = undefined;
    return next(e);
  });
  on("session.start", async ($, e, next) => {
    const result = await next(e);
    if (await $.env.get("LIFEAGENT_TASK_ID").catch(() => "")) return result;
    const mine = ++generation;
    void receive($, () => mine === generation, () => activeTurn).catch(() => {});
    return result;
  });
  on("session.end", ($, e, next) => {
    if (e.reason !== "clear" && e.reason !== "resume") generation++;
    return next(e);
  });
};
