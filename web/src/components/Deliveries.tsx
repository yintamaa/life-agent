import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Circle, CircleDot } from "lucide-react";
import { postJSON, req } from "../api";
import type { WorkflowRun } from "../types";
import {
  checkDeliveryProfile,
  chooseDeliveryProfile,
  createCardActionGuard,
  type DeliveryProfile,
  type DeliveryTarget,
} from "../packages/controls/deliveryTarget";
import { admin } from "./Knowledge";
import "./deliveries.css";

type Data = { profiles: DeliveryProfile[] | null; runs: WorkflowRun[] | null };
const path = "/api/dev/deliveries";
const state: Record<string, string> = { running: "进行中", waiting: "等你确认", failed: "需要处理", done: "已完成", cancelled: "已取消" };

function DeliveryRun({ r, pendingAction, cardError, onClearError, peek, onAct }: {
  r: WorkflowRun;
  pendingAction: string;
  cardError: string;
  onClearError: (id: string) => void;
  peek: (id: string) => void;
  onAct: (id: string, action: string, body: object, draftVersion: number, getLatestVersion: () => number) => Promise<{ ok: boolean; clearDraft: boolean }>;
}) {
  const d = r.delivery!;
  const [feedback, write] = useState("");
  const [mr, bind] = useState("");
  const draftVersion = useRef(0);
  const runBusy = !!pendingAction;
  const step = r.steps[r.current];
  const waiting = r.state === "waiting", failed = r.state === "failed";
  const binding = failed && d.pending === "create";
  const active = waiting || failed || r.state === "running";
  const merge = waiting && !!d.mr;
  const canRevise = (waiting || failed) && r.current > 0 && !d.pending && (!d.repo || r.steps.slice(r.current).some(s => s.confirm));
  const hasFeedback = !!feedback.trim();

  const updateFeedback = (value: string) => {
    draftVersion.current++;
    write(value);
    if (cardError) onClearError(r.id);
  };
  const updateMr = (value: string) => {
    draftVersion.current++;
    bind(value);
    if (cardError) onClearError(r.id);
  };
  const act = async (action: string) => {
    if (runBusy) return;
    const version = draftVersion.current;
    const result = await onAct(
      r.id,
      action,
      { action, revision: r.revision, feedback, head: d.tested, mr: binding ? Number(mr) : d.mr },
      version,
      () => draftVersion.current,
    );
    if (result.ok && result.clearDraft) {
      write("");
      bind("");
    }
  };

  return <article className="studio-card delivery-run" aria-busy={runBusy || undefined}>
    <div className="studio-meta"><span>{state[r.state]}</span><b>{r.name}</b><small>{d.profile}</small>
      {d.url && <a href={d.url} target="_blank" rel="noopener noreferrer">查看 MR !{d.mr} ↗</a>}
    </div>
    <h2>{active ? step.instruction : r.state === "cancelled" ? "交付已停止" : d.repo ? "已核验合入结果" : "本地验证完成"}</h2>
    <small>{d.repo ? d.repo + " → " + d.target : "本地验证 · 不推送"} · {r.current}/{r.steps.length} 步</small>
    <progress value={r.current} max={r.steps.length} />
    <details open={active}><summary>交付步骤与产物</summary>
      <ol>{r.steps.map((s, i) => {
        const Icon = i < r.current ? Check : i === r.current ? CircleDot : Circle;
        return <li key={i} aria-current={i === r.current && active ? "step" : undefined}>
          <Icon size={15} aria-hidden="true"/><div>
            <div className="studio-meta"><b>{s.instruction}</b>
              {i === 1 && s.output && <a download={"meego-" + d.item + ".md"} href={"data:text/markdown;charset=utf-8," + encodeURIComponent(s.output)}>下载方案</a>}
              {s.task_id && <button type="button" className="btn btn-sm btn-quiet" onClick={() => peek(s.task_id!)}>打开任务</button>}
              {s.previous?.map((id, j) => <button type="button" key={id} className="btn btn-sm btn-quiet" onClick={() => peek(id)}>尝试 {j+1}</button>)}
            </div>
            {s.output && <details key={String(waiting || failed)} open={i === r.current || (waiting && !merge && i > 0) || (merge && i >= r.current - 4)}>
              <summary>{i === 1 ? "技术方案" : "查看结果"}</summary>
              <div className="studio-body">{s.output}</div>
            </details>}
          </div>
        </li>;
      })}</ol>
    </details>
    <small>分支 {d.branch}</small>
    {d.head && <p className="delivery-sha">{d.head === d.tested ? "测试通过" : "待验证"} · <code>{d.head}</code></p>}
    {d.history && <details><summary>操作记录</summary>{d.history.map((h, i) => <p key={i}>{h}</p>)}</details>}
    {r.error && <p role="alert">{r.error}</p>}
    {waiting && <p>{merge ? "确认后将复核 CI、仓库审批及提交号，并立即尝试合入。" : "请核对上方技术方案和两轮评审。" + (d.repo ? "确认后将开发、测试，评审通过后自动推送并创建 MR。" : "确认后将在隔离目录开发和测试。")}</p>}
    {binding && <input className="studio-find" placeholder="已有 MR 编号" aria-label="已有 MR 编号" type="number" min={1} readOnly={runBusy} value={mr} onChange={e => updateMr(e.target.value)}/>}
    {canRevise &&
      <textarea className="studio-find" aria-label="修改意见" placeholder="填写修改意见可退回重做" readOnly={runBusy} value={feedback} onChange={e => updateFeedback(e.target.value)} />}
    {canRevise && hasFeedback && <small role="status" className="delivery-hint">已填写修改意见：可点击「退回修改」，或清空意见后再确认/重试。</small>}
    {cardError && <p role="alert" className="delivery-card-err">{cardError}</p>}
    {active && <footer>
      {waiting && <button
        type="button"
        className="btn btn-primary"
        aria-disabled={runBusy || hasFeedback || undefined}
        onClick={() => {
          if (runBusy || hasFeedback) return;
          if (!merge || confirm("确认将 " + d.repo + " !" + d.mr + " 的提交 " + d.tested + " 合入 " + d.target + "？")) {
            void act(merge ? "merge" : "design");
          }
        }}
      >
        {pendingAction === "merge" ? "正在合入…" : pendingAction === "design" ? "正在确认…" : merge ? "确认并自动合入" : "确认方案，开始开发"}
      </button>}
      {binding && <button
        type="button"
        className="btn btn-primary"
        aria-disabled={runBusy || !Number(mr) || undefined}
        onClick={() => { if (!runBusy && Number(mr)) void act("bind"); }}
      >
        {pendingAction === "bind" ? "正在关联…" : "关联并重新核验"}
      </button>}
      {failed && !binding && <button
        type="button"
        className="btn btn-primary"
        aria-disabled={runBusy || hasFeedback || undefined}
        onClick={() => { if (!runBusy && !hasFeedback) void act("retry"); }}
      >
        {pendingAction === "retry" ? "正在提交…" : d.pending === "merge" ? "只查询合入结果" : "重新验证"}
      </button>}
      {canRevise && <button
        type="button"
        className="btn btn-ghost"
        aria-disabled={runBusy || !hasFeedback || undefined}
        onClick={() => { if (!runBusy && hasFeedback) void act("revise"); }}
      >
        {pendingAction === "revise" ? "正在退回…" : "退回修改"}
      </button>}
      <button
        type="button"
        className="btn btn-quiet"
        aria-disabled={runBusy || undefined}
        onClick={() => {
          if (runBusy) return;
          if (confirm("停止后续步骤？已推送的分支、MR 和已发出的合入请求会保留。")) void act("cancel");
        }}
      >
        {pendingAction === "cancel" ? "正在停止…" : "停止交付"}
      </button>
    </footer>}
  </article>;
}

export function Deliveries({ peek }: { peek: (id: string) => void }) {
  const [data, set] = useState<Data>();
  const [target, setTarget] = useState<DeliveryTarget>({ agent: "", project: "", repo: "", target: "" });
  const [input, edit] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [focus, select] = useState(new URLSearchParams(location.hash.split("?")[1]).get("delivery"));

  const seq = useRef(0);
  const submittingRef = useRef(false);
  const inputVersion = useRef(0);
  const targetRef = useRef(target);
  const profileField = useRef<HTMLSelectElement>(null);
  const guardRef = useRef(createCardActionGuard());
  const [cardState, setCardState] = useState(() => guardRef.current.snapshot());

  targetRef.current = target;
  const syncCards = useCallback(() => setCardState(guardRef.current.snapshot()), []);

  const fetchDeliveries = useCallback(async () => {
    const n = ++seq.current;
    const result = await req<Data>(path + (focus ? "?include=" + encodeURIComponent(focus) : ""), { headers: admin });
    if (n === seq.current) {
      setRefreshError("");
      set(result);
      setTarget(prev => checkDeliveryProfile(prev, result.profiles));
    }
    return result;
  }, [focus]);

  const reload = useCallback(async () => {
    try {
      await fetchDeliveries();
    } catch (e) {
      setRefreshError((e as Error).message);
    }
  }, [fetchDeliveries]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => { if (!document.hidden) void reload(); }, 4000);
    return () => clearInterval(timer);
  }, [reload]);

  const profiles = data?.profiles || [];
  const profile = target.agent ? profiles.find(p => p.agent === target.agent) : undefined;

  async function startDelivery(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    const trimmed = input.trim();
    if (!trimmed || !profiles.length) return;
    if (!targetRef.current.agent) {
      setSubmitError(targetRef.current.warning || "请先选择交付仓库并确认目标分支。");
      profileField.current?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    const accepted = targetRef.current;
    const version = inputVersion.current;

    try {
      // Pre-flight refresh closes the 4s polling gap so a server-side repo switch is caught before POST.
      const latest = await fetchDeliveries();
      const verified = checkDeliveryProfile(accepted, latest.profiles);
      if (!verified.agent) {
        setTarget(verified);
        setSubmitError(verified.warning || "交付目标已变更，请重新选择仓库后再提交。");
        requestAnimationFrame(() => profileField.current?.focus());
        return;
      }
      const r = await postJSON<WorkflowRun>(path, { agent: verified.agent, input: trimmed }, admin);
      select(r.id);
      if (inputVersion.current === version) edit("");
      await reload();
    } catch (err) {
      setSubmitError((err as Error).message);
      await reload();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function runCardAction(
    id: string,
    action: string,
    body: object,
    draftVer: number,
    getLatestVersion: () => number,
  ) {
    const ticket = guardRef.current.begin(id, action, draftVer);
    if (!ticket) return { ok: false, clearDraft: false };
    syncCards();
    try {
      const r = await postJSON<WorkflowRun>(path + "/" + id, body, admin);
      select(r.id);
      const result = guardRef.current.finish(ticket, "", getLatestVersion());
      syncCards();
      await reload();
      return { ok: true, clearDraft: result.clearDraft };
    } catch (err) {
      guardRef.current.finish(ticket, (err as Error).message, getLatestVersion());
      syncCards();
      await reload();
      return { ok: false, clearDraft: false };
    }
  }

  const runs = [...(data?.runs || [])].sort((a, b) => Number(b.id === focus) - Number(a.id === focus));

  return <div className="studio-scroll"><div className="studio-grid delivery"><section>
    {refreshError && <div className="delivery-banner" role="alert">
      <span>刷新交付列表失败 · {refreshError}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>重试</button>
    </div>}
    <form className="studio-card" aria-busy={submitting || undefined} onSubmit={startDelivery}>
      <h2>从 Meego 需求开始</h2>
      <div className="studio-meta">
        <input
          required
          readOnly={submitting}
          className="studio-find"
          aria-label="Meego 需求"
          placeholder="粘贴需求链接或 项目/编号"
          value={input}
          onChange={e => { inputVersion.current++; edit(e.target.value); if (submitError) setSubmitError(""); }}
        />
        {profiles.length > 0 && <select
          ref={profileField}
          aria-label="交付仓库"
          disabled={submitting}
          value={target.agent}
          onChange={e => {
            setTarget(chooseDeliveryProfile(profiles, e.target.value));
            if (submitError) setSubmitError("");
          }}
        >
          <option value="" disabled>请选择交付仓库</option>
          {profiles.map(p => <option key={p.agent} value={p.agent}>{p.agent} · {p.repo || "本地验证"}</option>)}
        </select>}
        <button
          type="submit"
          className="btn btn-primary"
          aria-disabled={submitting || !profiles.length || !target.agent || !input.trim() || undefined}
        >
          {submitting ? "正在核对并提交…" : profiles.length && !target.agent ? "请先选择仓库" : "开始交付"}
        </button>
      </div>
      {profile && <p>{profile.repo ? profile.project + " · " + profile.repo + " → " + profile.target : "本地验证模式 · 不推送、不建 MR、不合入"} · <code>{profile.test.join(" ")}</code></p>}
      {profiles.length > 0 && !profile && target.warning && <p role="status">{target.warning}</p>}
      {data && !profiles.length && <p>请在配置文件中设置本机 Codex 预设和 deliveries。</p>}
      {submitError && <p role="alert">{submitError}</p>}
    </form>
    {runs.map(r => <DeliveryRun
      key={r.id}
      r={r}
      pendingAction={cardState.pending[r.id] || ""}
      cardError={cardState.errors[r.id] || ""}
      onClearError={id => { guardRef.current.clearError(id); syncCards(); }}
      onAct={runCardAction}
      peek={peek}
    />)}
  </section><aside><div className="studio-card">
    <h2>两次确认</h2>
    <p><b>方案确认</b>　核对方案、实现风险与验收用例。确认后，Codex 才能改动隔离副本。</p>
    <p><b>合入确认</b>　已配置发布仓库时，本地测试和代码评审通过后自动创建 MR。CI 与仓库审批通过后，由你确认具体提交。</p>
    <small>需要本机 bytedcli 登录。重复提交会打开已有流程，可在工作流记录中继续查看。</small>
  </div></aside></div></div>;
}
