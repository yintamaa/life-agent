import type { EngineInterface, Register } from "claude-code";

// Explicit opt-in via --plugin-dir. Neither approvals nor forwarded messages
// are ever handled here. Recheck the session after every long poll (/clear).
async function receive($: EngineInterface, current: () => boolean) {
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
      const reply = await post("poll", {});
      if (!current()) return;
      if (reply.status === 204) continue;
      if (reply.status === 200) {
        const m = JSON.parse(reply.text);
        if (m.session !== session || session !== await $.session.id() || !current()) continue;
        let accepted = false;
        if (typeof m.text === "string" && m.text.trim() && !m.text.trim().startsWith("/") &&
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
  on("session.start", async ($, e, next) => {
    const result = await next(e);
    const mine = ++generation;
    void receive($, () => mine === generation).catch(() => {});
    return result;
  });
  on("session.end", ($, e, next) => {
    if (e.reason !== "clear" && e.reason !== "resume") generation++;
    return next(e);
  });
};
