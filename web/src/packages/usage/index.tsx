import { tr } from "@life-agent/language/locale";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartColumn, RefreshCw, X } from "lucide-react";
import { breakdown, count, groupNames, parts, price, sum, total, type Group, type Tokens, type Totals, type UsageReport } from "./stats";
import { QuotaView, useQuota, type QuotaSource } from "./quota";
import "./usage.css";
export type { Quota, QuotaSource, QuotaTarget } from "./quota";

export type { Tokens, UsageReport } from "./stats";

const ranges = [1, 7, 30] as const;
const shortDate = (day: string) => day.slice(5).replace("-", "/");
const amount = (stats: Totals) => !stats.records ? tr("无记录") : stats.reported ? count(total(stats)) : tr("未上报");

export function TurnUsage({ usage, cost_usd, cost_reported }: { usage?: Tokens; cost_usd?: number; cost_reported?: boolean }) {
  if (!usage && cost_usd == null && !cost_reported) return null;
  const text = [usage && `${count(total(usage))} Token`, (cost_usd != null || cost_reported) && price(cost_usd ?? 0)].filter(Boolean).join(" · ");
  if (!usage) return <span className="turn-usage">{text}</span>;
  return <details className="turn-usage">
    <summary>{text}</summary>
    {parts(usage).map(([label, value]) => `${label} ${count(value)}`).join(" · ")}
  </details>;
}

function Composition({ stats }: { stats: Totals }) {
  const tokens = parts(stats);
  return <>
    {stats.reported > 0 && <>
      {total(stats) > 0 && <div className="usage-strip" aria-hidden>
        {tokens.map(([name, value, color]) => <span key={name} style={{ flex: value, background: color }} />)}
      </div>}
      <dl className="usage-parts">
        {tokens.map(([name, value, color]) => <div key={name}>
          <dt><i style={{ background: color }} />{name}</dt><dd>{count(value)}</dd>
        </div>)}
      </dl>
    </>}
    <div className="usage-note">
      {tr("{0} 条记录中，{1} 条上报 Token", stats.records, stats.reported)}
      {stats.input_tokens > 0 && " " + tr("· 缓存命中率 {0}%", (stats.cached_input_tokens * 100 / stats.input_tokens).toFixed(1))}
      <br />{stats.priced ? tr("已报费用 {0}（{1} 条）", price(stats.cost_usd), stats.priced) : tr("费用未上报")}
    </div>
  </>;
}

function Calendar({ report, selected, onSelect }: {
  report: UsageReport; selected: string; onSelect: (day: string) => void;
}) {
  const daily = useMemo(() => report.days.map(day => sum(report.rows.filter(row => row.day === day))), [report]);
  const peak = Math.max(...daily.map(total), 1);
  const start = (new Date(report.days[0]).getUTCDay() + 6) % 7;
  const today = report.days[report.days.length - 1];
  return <section className="usage-calendar" aria-label={tr("近 30 天用量日历")}>
    <div className="usage-line"><h3>{tr("按天查看")}</h3><span>{shortDate(report.days[0])} – {shortDate(today)}</span></div>
    <div className="usage-grid">
      {Array.from(tr("一二三四五六日"), (name, index) => <span key={index}>{name}</span>)}
      {report.days.map((day, index) => {
        const stats = daily[index];
        const label = `${day} · ${amount(stats)}${stats.reported ? " Token" : ""}`;
        const level = Math.ceil(4 * Math.sqrt(total(stats) / peak));
        return <button key={day} type="button" title={label} aria-label={label} aria-pressed={selected === day}
          aria-current={day === today ? "date" : undefined} tabIndex={day === (selected || today) ? 0 : -1}
          onKeyDown={event => {
            const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
            if (!offset) return;
            event.preventDefault();
            const next = index + offset;
            if (!report.days[next]) return;
            event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
            onSelect(report.days[next]);
          }}
          data-level={level} data-missing={stats.records > 0 && !stats.reported}
          style={index === 0 ? { gridColumnStart: start + 1 } : undefined}
          onClick={() => onSelect(day)}>{Number(day.slice(-2))}</button>;
      })}
    </div>
    <div className="usage-scale"><i data-missing="true"/>{tr("未上报")}<span/>{tr("少")}{[0, 1, 2, 3, 4].map(level => <i key={level} data-level={level}/>)}{tr("多")}</div>
  </section>;
}

export function UsageView({ report, names }: { report: UsageReport; names: Record<string, string> }) {
  const [range, setRange] = useState<number | string>(7);
  const [group, setGroup] = useState<Group>("runtime");
  const today = report.days[report.days.length - 1];
  const active = typeof range === "string" && !report.days.includes(range) ? 7 : range;
  const selected = typeof active === "string" ? active : active === 1 ? today : "";
  const start = report.days.slice(-(typeof active === "number" ? active : 1))[0];
  const rows = report.rows.filter(row => selected ? row.day === selected : row.day >= start);
  const stats = sum(rows);
  const groups = breakdown(rows, group, names);
  return <>
    <div className="usage-ranges" role="group" aria-label={tr("统计范围")}>
      {ranges.map(days => {
        const since = report.days.slice(-days)[0];
        const period = sum(report.rows.filter(row => row.day >= since));
        return <button key={days} type="button" onClick={() => setRange(days)}
          aria-pressed={active === days || (days === 1 && selected === today)}>
          <span>{days === 1 ? tr("今天") : tr("近 {0} 天", days)}</span>
          <strong>{amount(period)}</strong>
        </button>;
      })}
    </div>
    <div className="usage-overview">
      <section aria-live="polite">
        <h3>{selected ? shortDate(selected) : `${shortDate(start)} – ${shortDate(today)}`} {tr("· 已上报 Token")}</h3>
        <strong className="usage-total">{amount(stats)}</strong>
        {stats.records > 0 ? <Composition stats={stats}/> : <p>{tr("这段时间没有用量记录。会话返回结果后，刷新即可查看。")}</p>}
      </section>
      <Calendar report={report} selected={selected} onSelect={setRange}/>
    </div>
    {rows.length > 0 && <section className="usage-groups">
      <div className="usage-line">
        <h3>{tr("用量分布")}</h3>
        <div role="group" aria-label={tr("分组方式")}>
          {(Object.keys(groupNames) as Group[]).map(key => <button type="button" key={key}
            aria-pressed={key === group} onClick={() => setGroup(key)}>{tr(groupNames[key])}</button>)}
        </div>
      </div>
      {groups.map(({ key, label, stats: item }) => <details key={`${group}:${key}`}>
        <summary><span>{label}</span>
          <span className="usage-track" aria-hidden><i style={{width: `${100 * total(item) / (total(stats) || 1)}%`}}/></span>
          <strong>{amount(item)}{item.reported > 0 && " Token"}</strong>
        </summary>
        <Composition stats={item}/>
      </details>)}
    </section>}
    <p className="usage-note">{tr("按工作台所在电脑的时间统计平台任务回执，含缓存，未上报的部分不计入总量。原窗口的独立活动不计入。")}</p>
  </>;
}

type UsageSource = { quota?: QuotaSource; load: (signal: AbortSignal) => Promise<UsageReport>; names: Record<string, string> };

export function UsageButton({ load, quota, names, className = "", label, renderDialog = panel => panel }: UsageSource & {
  className?: string; label?: string; renderDialog?: (panel: ReactNode) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const panel = dialog.current!;
    const button = trigger.current!;
    const back = () => setOpen(false);
    panel.showModal();
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      panel.close();
      button.focus({ preventScroll: true });
      if (history.state?.usagePanel === id) history.back();
    };
  }, [open, id]);
  const close = () => setOpen(false);
  return <>
    <button type="button" ref={trigger} className={`usage-button ${className}`} aria-label={tr("用量统计")} title={tr("用量统计")}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => {
        if (matchMedia("(pointer: coarse)").matches) history.pushState({ ...history.state, usagePanel: id }, "");
        setOpen(true);
      }}>
      <ChartColumn size={label ? 20 : 18} strokeWidth={1.8} aria-hidden/>
      {label && <span>{label}</span>}
    </button>
    {open && renderDialog(
      <dialog ref={dialog} id={id} aria-label={tr("用量统计")} className="usage-dialog"
        onKeyDown={event => event.stopPropagation()}
        onCancel={event => { event.preventDefault(); close(); }}
        onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <UsagePanel load={load} quota={quota} names={names} onClose={close}/>
      </dialog>)}
  </>;
}

export function UsagePanel({ load, quota, names, onClose }: UsageSource & { onClose?: () => void }) {
  const [showQuota, setShowQuota] = useState(false);
  const plans = useQuota(showQuota ? quota : undefined);
  const [report, setReport] = useState<UsageReport>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let controller: AbortController | undefined;
    async function read() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      setPending(true);
      setError("");
      try {
        const data = await load(signal);
        if (!signal.aborted) setReport(data);
      } catch (failure) {
        const status = (failure as { status?: number })?.status;
        if (!signal.aborted) setError(status === 404 ? "当前工作台版本不支持用量统计，请更新 Hub 后重试。"
          : status === 503 ? "尚未启用 Agent 协同，请在电脑工作台配置节点后重试。"
          : "用量读取失败，请检查工作台连接后重试。");
      } finally {
        if (!signal.aborted) setPending(false);
      }
    }
    const visible = () => { if (document.visibilityState === "visible") void read(); };
    void read();
    document.addEventListener("visibilitychange", visible);
    return () => { controller?.abort(); document.removeEventListener("visibilitychange", visible); };
  }, [load, revision]);
  const busy = showQuota ? plans.pending : pending;
  const issue = showQuota ? plans.error : error;
  return <section className="usage-panel" aria-label={tr("用量统计")}>
    <div className="usage-line">
      {quota ? <div className="usage-switch" role="group" aria-label={tr("用量类型")}>
        <button type="button" aria-pressed={!showQuota} onClick={() => setShowQuota(false)}>{tr("Token 用量")}</button>
        <button type="button" aria-pressed={showQuota} onClick={() => setShowQuota(true)}>{tr("套餐额度")}</button>
      </div> : <h2>{tr("Token 用量")}</h2>}
      {!showQuota && report && <span>{tr("截至")} {shortDate(report.as_of.slice(0, 10))} {report.as_of.slice(11, 16)}</span>}
      <button type="button" disabled={busy} onClick={showQuota ? plans.refresh : () => refresh(value => value + 1)}>
        <RefreshCw size={14} aria-hidden/>{busy ? tr("读取中…") : issue ? tr("重试") : tr("刷新")}
      </button>
      {onClose && <button type="button" aria-label={tr("关闭用量统计")} title={tr("关闭用量统计")} onClick={onClose}><X size={18} aria-hidden/></button>}
    </div>
    {issue && <p role="alert">{tr(issue)}{(showQuota ? plans.rows.length > 0 : report) && " " + tr("仍显示上次结果。")}</p>}
    {showQuota && (!issue || plans.rows.length > 0) && (busy && !plans.rows.length
      ? <p className="usage-note" role="status">{tr("正在获取工具列表…")}</p>
      : <QuotaView rows={plans.rows} names={names} retry={plans.retry}/>)}
    {report && <div className="usage-token-body" hidden={showQuota}>
      <UsageView report={report} names={names}/>
    </div>}
  </section>;
}
