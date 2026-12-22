import { isEnglish, locale, tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";

export type QuotaTarget = { node: string; runtime?: string; status: string; result?: Quota; at?: number };
type Window = { group?: string; minutes: number; remaining_percent?: number; remaining_count?: number; resets_at?: number };
export type Quota = { runtime: string; status: string; plan?: string; blocked?: boolean; windows?: Window[] };
export type QuotaSource = {
  list: (signal: AbortSignal) => Promise<QuotaTarget[]>;
  read: (node: string, runtime: string, signal: AbortSignal) => Promise<Quota>;
};
type Row = QuotaTarget;

function key(target: QuotaTarget) { return JSON.stringify([target.node, target.runtime]); }

// Opening and polling read Hub snapshots only. Explicit retries can invoke a tool.
export function useQuota(source: QuotaSource | undefined) {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [listing, setListing] = useState(true);
  const [revision, reload] = useState(0);
  const controller = useRef<AbortController>();
  const reads = useRef(0);
  const active = useRef(new Set<string>());

  async function read(target: QuotaTarget) {
    const signal = controller.current?.signal;
    const id = key(target);
    if (!source || !signal || signal.aborted || !target.runtime || active.current.has(id)) return;
    reads.current++;
    active.current.add(id);
    const update = (row: Row) => {
      if (!signal.aborted) setRows(list => list.map(item => key(item) === id ? row : item));
    };
    update({ ...target, status: "loading" });
    try {
      const result = await source.read(target.node, target.runtime, signal);
      if (result.runtime !== target.runtime) throw Error("Unexpected quota runtime");
      update(["timeout", "failed"].includes(result.status) ? { ...target, status: result.status }
        : { ...target, status: result.status, result, at: Date.now() });
    } catch {
      update({ ...target, status: "failed" });
    } finally {
      if (!signal.aborted) { reads.current++; active.current.delete(id); }
    }
  }

  useEffect(() => {
    if (!source) {
      setRows([]);
      setError("");
      setListing(true);
      return;
    }
    const request = new AbortController();
    controller.current = request;
    active.current.clear();
    setListing(true);
    setError("");
    let timer: ReturnType<typeof setTimeout>;
    async function sync() {
      try {
        const before = reads.current;
        const list = await source!.list(request.signal);
        if (request.signal.aborted) return;
        if (!active.current.size && before === reads.current) setRows(list);
        setError("");
      } catch (failure: any) {
        if (!request.signal.aborted) setError(failure?.status === 404 ? "当前工作台不支持查询套餐额度，请先更新 Hub。"
          : failure?.status === 503 ? "尚未启用 Agent 协同，请先连接执行电脑。"
          : "无法获取工具列表，请检查工作台连接后重试。");
      } finally {
        if (!request.signal.aborted) {
          setListing(false);
          timer = setTimeout(sync, 15000);
        }
      }
    }
    void sync();
    return () => { request.abort(); clearTimeout(timer); };
  }, [source, revision]);

  return { rows, error, pending: listing || rows.some(t => t.status === "loading"),
    refresh: () => reload(r => r + 1), retry: read };
}

function period(minutes: number) {
  if (!minutes) return tr("当前周期");
  return minutes % 1440 === 0 ? tr("{0} 天", minutes / 1440)
    : minutes % 60 === 0 ? tr("{0} 小时", minutes / 60) : tr("{0} 分钟", minutes);
}

const pad = (value: number) => String(value).padStart(2, "0");
function stamp(date: Date) { return pad(date.getHours()) + ":" + pad(date.getMinutes()); }
function resetDate(seconds: number) {
  const d = new Date(seconds * 1000);
  if (isEnglish()) return d.toLocaleDateString(locale(), { month: "short", day: "numeric" }) + " " + stamp(d);
  return (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 " + stamp(d);
}
function percent(p: number) {
  if (p > 0 && p < .1) return "<0.1%";
  if (p > 99.9 && p < 100) return ">99.9%";
  return Number(p.toFixed(1)) + "%";
}

function WindowRow({ window: w, now }: { window: Window; now: number }) {
  const p = w.remaining_percent;
  const expired = !!w.resets_at && w.resets_at * 1000 <= now;
  const valid = p != null && Number.isFinite(p) && p >= 0 && p <= 100;
  const count = w.remaining_count;
  const text = valid ? percent(p) : count != null && Number.isSafeInteger(count) && count >= 0 ? tr("{0} 次", count.toLocaleString(locale())) : "";
  return <div className="quota-window">
    <span>{period(w.minutes)}</span>
    <strong>{expired ? tr("等待更新") : text ? tr("剩余 {0}", text) : tr("未上报")}</strong>
    {valid && !expired && <span className="quota-meter" aria-hidden><i style={{ width: p + "%" }}/></span>}
    <span className="quota-reset">{expired ? tr("已到重置时间") : w.resets_at ? tr("{0} 重置", resetDate(w.resets_at)) : tr("未提供重置时间")}</span>
  </div>;
}

function statusText({ runtime, status }: Row) {
  switch (status) {
    case "ready": return tr("等待后台首次更新…");
    case "loading": return tr("正在查询套餐额度…");
    case "offline": return tr("电脑已离线。重新连接后自动更新。");
    case "missing": return tr("未安装。安装后请在设置中重新检查工具。");
    case "wrong_cli": return tr("请检查执行电脑上的工具版本和命令路径。");
    case "disabled": return tr("已在执行电脑上停用。");
    case "detected": return tr("尚未启用。请在执行电脑上确认工具授权。");
    case "unavailable": return tr("未发现可用工具。请在执行电脑重新检查。");
    case "unverified": return tr("工具或登录检查未通过。请在执行电脑确认登录，再到「AI 工具与项目」重新检查。");
    case "upgrade": return tr("请更新执行电脑的节点后刷新。");
    case "unsupported": return runtime === "t3" ? tr("暂不能查询，请到所用模型的服务商查看。")
      : runtime === "traecli" ? tr("暂不能查询，请在 TRAE 中查看账号权益。") : tr("当前工具版本不支持查询，请在原工具中查看。");
    case "unreported": return runtime === "claude-code" ? tr("当前登录未提供额度，可在 Claude Code 输入 /usage 核对。")
      : runtime === "codex" ? tr("当前登录未提供额度，可在 Codex 输入 /status 核对。") : tr("工具未提供可用的套餐额度，请在原工具中核对。");
    case "timeout": return tr("工具响应超时。请检查网络后重试。");
    default: return tr("查询失败。请检查执行电脑的登录和网络后重试。");
  }
}

function groupTitle(group: string) {
  return group === "Gemini Models" ? "Gemini" : group === "Claude and GPT models" ? tr("Claude 与 GPT")
    : group.startsWith("#") ? tr("模型组") + " " + group : group;
}

export function QuotaView({ rows, names, retry }: { rows: Row[]; names: Record<string,string>; retry: (row: Row) => void }) {
  const [, setNow] = useState(Date.now);
  const now = Date.now();
  useEffect(() => {
    const current = Date.now();
    const next = Math.min(...rows.flatMap(row => (row.result?.windows ?? []).map(w => (w.resets_at ?? 0) * 1000)).filter(t => t > now));
    if (!isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(next - current + 50, 0), 2147483647));
    return () => clearTimeout(timer);
  }, [rows, now]);

  const other = (row: Row) => ["missing", "disabled", "detected"].includes(row.status);
  const inactive = rows.filter(other);
  const render = (row: Row) => {
    const name = row.runtime ? names[row.runtime] || row.runtime : row.node;
    const result = row.result;
    const windows = result?.windows ?? [];
    const retryable = ["failed", "timeout", "unreported"].includes(row.status);
    return <section className="quota-card" key={key(row)} aria-label={name + (row.runtime ? " · " + row.node : "")}
      aria-live="polite" aria-busy={row.status === "loading"}>
      <div className="usage-line">
        <h3>{name}{result?.plan && <span className="quota-plan">{result.plan}</span>}</h3>
        {row.runtime && <span className="quota-node">{row.node}</span>}
        {!!row.at && <span>{tr("{0} 读取", resetDate(row.at / 1000))}</span>}
        {retryable && <button type="button" aria-label={tr("重试查询") + " " + name + " · " + row.node} onClick={() => retry(row)}>{tr("重试")}</button>}
      </div>
      {row.status !== "ok" && result?.status === "ok" && <p className="usage-note">{tr("仍显示上次结果。")}</p>}
      {row.status !== "ok" && <p className="usage-note">{statusText(row)}</p>}
      {result?.blocked && <p role="alert">{tr("服务商提示当前无法使用套餐内额度。")}</p>}
      {windows.map((w,i) => <div key={i}>
        {w.group && w.group !== windows[i-1]?.group && <h4>{groupTitle(w.group)}</h4>}
        <WindowRow window={w} now={now}/>
      </div>)}
    </section>;
  };
  if (!rows.length) return <p className="usage-note">{tr("还没有连接执行电脑。连接后刷新即可查看套餐额度。")}</p>;
  return <div className="quota-view">
    <p className="usage-note">{tr("后台每 5 分钟自动更新。额度包含小刺以外的使用。同一账号在多台电脑上共享额度。重置时间按本机时区显示。")}</p>
    {rows.filter(row => !other(row)).map(render)}
    {inactive.length > 0 && <details className="quota-other" open={inactive.length === rows.length}>
      <summary>{tr("未启用的工具（{0}）", inactive.length)}</summary>{inactive.map(render)}
    </details>}
  </div>;
}
