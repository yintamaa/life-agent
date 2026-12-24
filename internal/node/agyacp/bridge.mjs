// One process, one existing session. Commands arrive over stdin, never argv.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { AgyAcpClient, PromptSession, mapPermissionToolCall, mapElicitationRequest, mapElicitationAnswer } from "./acp.mjs";

const emit = event => process.stdout.write(JSON.stringify(event) + "\n");
const cancelled = { outcome: { outcome: "cancelled" } };
const permissions = new Map();
let client, session, id, turn, steer, stopping = false, cancelling = false;

function ask(event, answer) {
  return new Promise(resolve => {
    const request = randomUUID();
    const timer = setTimeout(() => finish(), 300000);
    function finish(command) {
      clearTimeout(timer);
      permissions.delete(request);
      emit({ type: "resolved", request });
      resolve(answer(command));
    }
    permissions.set(request, finish);
    emit({ type: "permission", request, ...event });
  });
}

function permission(p) {
  if (!turn || cancelling || p?.sessionId !== id || !Array.isArray(p.options) || !p.toolCall || permissions.size >= 16) return cancelled;
  const option = kind => p.options.find(o => o?.kind === kind)?.optionId;
  const allow = option("allow_once"), deny = option("reject_once");
  const mapped = mapPermissionToolCall(p.toolCall);
  const text = mapped.isPlan ? mapped.plan : p.toolCall.title;
  // Never ask the user to approve a partial plan or change the agent's mode.
  if (!allow || typeof text !== "string" || !text.trim() || text.length > 32768) return cancelled;
  return ask({ title: mapped.isPlan ? "agy 请求确认计划" : "agy 请求执行操作", text }, c => {
    const optionId = c?.action === "allow" ? allow : c?.action === "deny" ? deny : null;
    return optionId ? { outcome: { outcome: "selected", optionId } } : cancelled;
  });
}

function elicit(p) {
  const cancel = { action: "cancel" };
  if (!turn || cancelling || p?.sessionId !== id || p.mode !== "form" || permissions.size >= 16) return cancel;
  // Forward only agy's ask_question fields. Do not turn login URLs, secret
  // prompts or arbitrary MCP forms into ordinary chat replies.
  const fields = Object.entries(p.requestedSchema?.properties ?? {});
  const raw = JSON.stringify(p.requestedSchema ?? {});
  if (!fields.length || fields.length > 16 || raw.length > 32768 ||
      fields.some(([k,v]) => !/^q\d+(_other)?$/.test(k) || !["string","array"].includes(v?.type) || v.format || v.writeOnly) ||
      /password|passphrase|token|secret|api[_ -]?key|credential|验证码|密码|密钥|口令|令牌/i.test(raw + (p.message ?? ""))) return cancel;
  const mapped = mapElicitationRequest(p);
  if (!mapped?.questions?.length) return cancel;
  const questions = mapped.questions.map((q,i) => ({
    id: String(i), question: q.question, multi: q.multi_select, options: q.options.map(o => o.label),
  }));
  if (new Set(questions.map(q => q.question)).size !== questions.length) return cancel;
  return ask({title:"agy 提问", text:"", questions}, c => {
    if (c?.action !== "answer") return cancel;
    const answers = Object.fromEntries(questions.map(q => [q.question,c.answers[q.id]]));
    return mapElicitationAnswer(mapped, {answers});
  });
}

async function close() {
  if (stopping) return;
  stopping = true;
  for (const finish of permissions.values()) finish();
  if (client) {
    if (turn) await client.cancel(id).catch(() => {});
    if (session && !turn) await client.closeSession(id, { noSpawn: true }).catch(() => {});
    await client.stop();
  }
  process.exit(0);
}

async function open(cfg) {
  id = cfg.session;
  client = new AgyAcpClient({
    // agy records the process cwd as an additional workspace. Keep the client's
    // temporary log directory out of the original session. No shell interpolation.
    sandbox: ["/bin/sh", "-c", 'cd "$1" && shift && exec "$@"', "moki", cfg.cwd],
    bin: cfg.bin, args: ["acp", "--disable-telemetry"],
    // Use the node's PATH without prepending another host's assistant tools.
    env: { PATH: process.env.PATH, ANTIGRAVITY_CLI_CONFIG_DIR: cfg.dir },
    onPermissionRequest: permission, onElicitationRequest: elicit,
    initTimeoutMs: 10000,
  });
  client.on("update", ({sessionId, update: u}) => {
    if (!turn || sessionId !== id || !u) return;
    if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && typeof u.content.text === "string") {
      emit({ type: "text", text: u.content.text.slice(0, 65536) });
    }
    if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      const done = ["completed", "failed", "cancelled"].includes(u.status);
      if (done || u.title) emit({ type: "tool", text: done ? "" : String(u.title).slice(0, 120) });
    }
  });
  await client.ensureStarted(10000);
  const child = client.proc;
  child.once("exit", close);
  if (!statSync(cfg.cwd).isDirectory()) throw Error();
  const result = await client.ensureSessionLoaded(id, cfg.cwd, [], [], {expectedProc: child});
  if (result?.sessionId !== id || child !== client.proc) throw Error();
  session = new PromptSession(client, id);
}

async function command(c) {
  const ack = (ok = true) => emit({type:"ack", ok});
  if (c.action === "open" && !client) {
    await open(c);
    return emit({type:"ack", ok:true, pid:client.proc.pid});
  }
  if (!session || stopping || (turn || "") !== c.turn || cancelling) return ack(false);
  if (c.action === "interrupt" && turn) {
    cancelling = true;
    for (const finish of permissions.values()) finish();
    await client.cancel(id);
    return ack();
  }
  if (["allow", "deny", "answer"].includes(c.action)) {
    const finish = permissions.get(c.request);
    if (!finish) return ack(false);
    finish(c);
    return ack();
  }
  if (c.action !== "send" || permissions.size || (turn && !steer)) return ack(false);
  const blocks = c.text ? [{type:"text", text:c.text}] : [];
  for (const url of c.images || []) {
    const [head, data] = url.split(",");
    blocks.push({type:"image", mimeType:head.slice(5,-7), data});
  }
  if (turn) return steer(blocks, {onSent: () => ack(), onUnsent: () => ack(false)});
  turn = randomUUID();
  let sent = false;
  const result = await session.run(blocks, {
    continuing:true, cancelled: () => cancelling || stopping,
    startSteering: send => { steer = send; }, stopSteering: () => { steer = null; },
    drain: async pending => { await pending; return true; },
    onSent: () => { sent = true; emit({type:"start", turn}); ack(); },
  });
  for (const finish of permissions.values()) finish();
  if (stopping || !client.proc) return; // a disconnected worker cannot confirm completion
  turn = undefined;
  cancelling = false;
  if (!sent) return ack(false);
  emit({type:"end", failed:!!result.failure || !["end_turn","cancelled"].includes(result.result?.stopReason)});
}

const input = createInterface({input:process.stdin, crlfDelay:Infinity});
input.on("line", line => {
  command(JSON.parse(line)).catch(() => { emit({type:"ack", ok:false}); void close(); });
});
input.on("close", close);
process.on("SIGTERM", close);
