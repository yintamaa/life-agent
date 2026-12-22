import { useCallback, useEffect, useRef, useState } from "react";
import { GitPullRequest, Plus, Settings2 } from "lucide-react";
import { api, newOpKey, postJSON, req } from "../api";
import type { AgentPreset, Template } from "../types";
import { checkRepo, chooseRepo, type RepoTarget } from "../packages/controls/repoTarget";
import { createCardActionGuard } from "../packages/controls/deliveryTarget";
import { Deliveries } from "./Deliveries";
import { admin, stamp, StudioDialog } from "./Knowledge";

const modes = { notify: "仅通知", advise: "只读分析", agent: "持续跟踪" };
const states = { notice: "未处理", queued: "等待派发", sending: "核对投递", sent: "已交给 Agent", failed: "投递失败", archived: "已归档" };
const kinds = { pr: "PR", mr: "MR", ci: "CI 失败", mention: "评论", issue: "Issue", alert: "告警", release: "发布" };
type Source = { repo: string; mode: keyof typeof modes; agent: string; paused: boolean; poll: boolean; checked?: number; problem?: string };
type Dev = { id: string; repo: string; thread: string; title: string; detail: string; kind: keyof typeof kinds; url: string; task: string; task_state: string; run: string; state: keyof typeof states; created: number; problem: string; agent: string };
const blank: Source = { repo: "", mode: "notify", agent: "", paused: false, poll: false };
function agentsMenu(agents: AgentPreset[]) {
  return <><option value="">选只读 Agent</option>{agents.map(a => <option value={a.name} key={a.name}>{a.title || a.name}{a.available ? "" : " · 离线"}</option>)}</>;
}
type Action = (id: string, action: string, target?: string) => Promise<boolean>;

function EventRow({ e, agents, flows, pendingAction, cardError, onClearError, act, peek }: {
  e: Dev;
  agents: AgentPreset[];
  flows: Template[];
  pendingAction: string;
  cardError: string;
  onClearError: (id: string) => void;
  act: Action;
  peek: (id: string) => void;
}) {
  const [agent, choose] = useState("");
  const [flow, pick] = useState("");
  const [confirmFlow, setConfirmFlow] = useState("");
  const workflowBtnRef = useRef<HTMLButtonElement>(null);
  const busy = !!pendingAction;
  const idle = !e.run && e.state !== "sending" && e.state !== "archived";
  const pickedFlow = flows.find(f => f.id === flow);

  useEffect(() => {
    if (confirmFlow && confirmFlow !== flow) setConfirmFlow("");
  }, [confirmFlow, flow]);

  return <article className="studio-card" aria-busy={busy || undefined}>
    <div className="studio-meta"><span>{kinds[e.kind]}</span><b>{e.repo} · {e.thread}</b><small>{stamp(e.created)}</small></div>
    <h2>{e.title}</h2>
    {e.detail && <details><summary>查看事件内容</summary><div className="studio-body">{e.detail}</div></details>}
    <div className="studio-meta"><small>{states[e.state]} {e.agent} {e.task_state}</small>
      {e.url && <a href={e.url} target="_blank" rel="noopener noreferrer">查看来源 ↗</a>}
      {e.task_state && <button type="button" className="btn btn-ghost btn-sm" onClick={() => peek(e.task)}>查看分析</button>}
      {e.run && <a href={"#/agents?run=" + encodeURIComponent(e.run)}>工作流记录</a>}
    </div>
    {e.state === "sending" && <p>正在核对投递。若服务曾中断，请先核对任务记录，避免重复执行。</p>}
    {e.problem && <p role="alert">{e.problem}</p>}
    {cardError && <p role="alert">{cardError}</p>}
    {idle && <footer>
      {(e.state === "notice" || e.state === "failed") && agents.length > 0 && <>
        <select aria-label="只读 Agent" disabled={busy} value={agent} onChange={v => { choose(v.target.value); if (cardError) onClearError(e.id); }}>{agentsMenu(agents)}</select>
        <button
          type="button"
          className="btn btn-ghost"
          aria-disabled={busy || !agent || undefined}
          onClick={() => { if (!busy && agent) void act(e.id, "analyze", agent); }}
        >
          {pendingAction === "analyze" ? "正在派发…" : "开始分析"}
        </button>
      </>}
      {e.state !== "queued" && flows.length > 0 && <>
        <select aria-label="工作流" disabled={busy} value={flow} onChange={v => { pick(v.target.value); setConfirmFlow(""); if (cardError) onClearError(e.id); }}>
          <option value="">选择工作流</option>
          {flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <button
          type="button"
          ref={workflowBtnRef}
          className="btn btn-ghost"
          aria-disabled={busy || !flow || undefined}
          onClick={() => { if (!busy && flow) setConfirmFlow(flow); }}
        >
          {pendingAction === "workflow" ? "正在启动…" : "运行工作流"}
        </button>
      </>}
      <button
        type="button"
        className="btn btn-quiet"
        aria-disabled={busy || undefined}
        onClick={() => { if (!busy) void act(e.id, "archive"); }}
      >
        {pendingAction === "archive"
          ? (e.state === "queued" ? "正在取消…" : "正在归档…")
          : (e.state === "queued" ? "取消排队" : "归档")}
      </button>
      {confirmFlow && pickedFlow && <div
        className="studio-confirm"
        role="region"
        aria-label="确认运行工作流"
        onKeyDown={ev => {
          if (ev.key === "Escape") {
            ev.stopPropagation();
            setConfirmFlow("");
            workflowBtnRef.current?.focus();
          }
        }}
      >
        <span>将该事件原文交给「{pickedFlow.name}」？工作流按已有权限执行，可能写入文件。</span>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          aria-disabled={busy || undefined}
          onClick={async () => {
            if (busy) return;
            const ok = await act(e.id, "workflow", pickedFlow.id);
            if (ok) setConfirmFlow("");
          }}
        >
          {pendingAction === "workflow" ? "正在启动…" : "确认运行"}
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            setConfirmFlow("");
            workflowBtnRef.current?.focus();
          }}
        >
          取消
        </button>
      </div>}
    </footer>}
  </article>;
}

export function DeveloperPage({ onPeek }: { onPeek: (id: string) => void }) {
  const [data, set] = useState<{sources: Source[]; events: Dev[]}>();
  const [agents, presets] = useState<AgentPreset[]>([]);
  const [flows, templates] = useState<Template[]>([]);
  const [source, edit] = useState<Source>();
  const [secret, setSecret] = useState<{ repo: string; value: string }>();
  const [copyStatus, setCopyStatus] = useState("");
  const [manual, input] = useState<{ id: string; target: RepoTarget }>();
  const repoField = useRef<HTMLSelectElement>(null);
  const request = useRef(0);
  const applied = useRef(0);
  const [tab, select] = useState(location.hash.includes("delivery=") ? "Meego 交付" : "事件");
  const [dialogError, setDialogError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [dialogBusy, setDialogBusy] = useState(false);
  const dialogBusyRef = useRef(false);
  const [rotate, reset] = useState(false);
  const [repo, filter] = useState("");
  const eventGuard = useRef(createCardActionGuard());
  const [eventState, setEventState] = useState(() => eventGuard.current.snapshot());
  const syncEvents = useCallback(() => setEventState(eventGuard.current.snapshot()), []);

  const reload = useCallback(async () => {
    const version = ++request.current;
    try {
      const next = await req<{sources: Source[]; events: Dev[]}>("/api/dev");
      if (version < applied.current) return;
      applied.current = version;
      setRefreshError("");
      set(next);
      input(draft => {
        if (!draft) return draft;
        const target = checkRepo(draft.target, next.sources || []);
        return target === draft.target ? draft : { ...draft, target };
      });
    } catch (e) {
      if (version === request.current) {
        applied.current = version;
        setRefreshError((e as Error).message);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
    api.agents().then(a => presets(a.filter(p => p.runtime !== "agy"))).catch(() => {});
    api.templates().then(a => templates(a.filter(f => f.kind === "workflow"))).catch(() => {});
    const id = setInterval(() => void reload(), 8000); return () => clearInterval(id);
  }, [reload]);

  const close = () => {
    edit(undefined);
    input(undefined);
    setSecret(undefined);
    setCopyStatus("");
    reset(false);
    setDialogError("");
  };

  async function submitDialog(path: "sources" | "manual", body: Record<string, unknown>) {
    if (dialogBusyRef.current) return;
    dialogBusyRef.current = true;
    setDialogBusy(true);
    setDialogError("");
    const submittedRepo = typeof body.repo === "string" ? body.repo : "";
    try {
      const r = await postJSON<{secret?: string}>("/api/dev/" + path, body, admin);
      if (r.secret) {
        setSecret({ repo: submittedRepo, value: r.secret });
        setCopyStatus("");
      } else {
        close();
        if (path === "manual") { select("事件"); filter(""); }
      }
      await reload();
    } catch (e) {
      setDialogError((e as Error).message);
      if (path === "manual") await reload();
    } finally {
      dialogBusyRef.current = false;
      setDialogBusy(false);
    }
  }

  async function runEventAction(id: string, action: string, target?: string): Promise<boolean> {
    const ticket = eventGuard.current.begin(id, action);
    if (!ticket) return false;
    syncEvents();
    try {
      await postJSON("/api/dev/events/" + id, { action, target }, admin);
      eventGuard.current.finish(ticket);
      syncEvents();
      await reload();
      return true;
    } catch (e) {
      eventGuard.current.finish(ticket, (e as Error).message);
      syncEvents();
      return false;
    }
  }

  async function copySecret(value: string) {
    try {
      if (!navigator.clipboard?.writeText) throw Error("unavailable");
      await navigator.clipboard.writeText(value);
      setCopyStatus("已复制密钥到剪贴板。");
    } catch {
      setCopyStatus("无法自动复制，请点击下方密钥区域手动复制。");
    }
  }

  const sources = data?.sources || [];
  const events = data?.events.filter(e => (tab === "归档") === (e.state === "archived") && (!repo || e.repo === repo));
  const existing = sources.some(d => d.repo === source?.repo);
  return <div className="page studio">
    <header className="page-head">
      <div className="page-title-row"><h1>研发自动化</h1><button type="button" className="btn btn-primary" onClick={() => { setDialogError(""); edit(blank); }}><Plus size={15}/>接入仓库</button></div>
      <div className="tabs">{["事件", "Meego 交付", "归档", "订阅"].map(t => <button type="button" key={t} className={"tab" + (t === tab ? " is-active" : "")} onClick={() => select(t)}>{t}</button>)}</div>
    </header>
    {tab === "Meego 交付" ? <Deliveries peek={onPeek} /> : <div className="studio-scroll"><div className="studio-grid">
      <section>
        {refreshError && <p role="alert">刷新研发数据失败 · {refreshError} <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>重试</button></p>}
        {tab === "订阅" ? sources.map(d => <article key={d.repo} className="studio-card">
          <div className="studio-row"><h2>{d.repo}</h2><button type="button" className="btn btn-ghost" onClick={() => { setDialogError(""); edit(d); }}><Settings2 size={14}/>设置</button></div>
          <p>{d.paused ? "已暂停" : modes[d.mode]} · {d.agent} {d.poll ? "GitHub 轮询" : "Webhook / 手动录入"}</p>
          <small>{d.poll && d.checked ? "上次检查 " + stamp(d.checked) : "/api/dev/hooks/" + d.repo}</small>
          {d.poll && d.problem && <p role="alert">{d.problem}</p>}
        </article>) : <>
          {!!sources.length && <div className="studio-row studio-filter">
            <select aria-label="筛选仓库" value={repo} onChange={e => filter(e.target.value)}><option value="">全部仓库</option>
              {repo && !sources.some(d => d.repo === repo) && <option disabled value={repo}>{repo} · 不可用</option>}
              {sources.map(s => <option key={s.repo}>{s.repo}</option>)}</select>
            <button type="button" className="btn btn-ghost" disabled={sources.every(d => d.paused)} onClick={() => { setDialogError(""); input({ id: newOpKey(), target: chooseRepo(sources, repo) }); }}>录入事件</button>
          </div>}
          {events?.map(e => <EventRow
            e={e}
            key={e.id}
            agents={agents}
            flows={flows}
            pendingAction={eventState.pending[e.id] || ""}
            cardError={eventState.errors[e.id] || ""}
            onClearError={id => { eventGuard.current.clearError(id); syncEvents(); }}
            peek={onPeek}
            act={runEventAction}
          />)}
        </>}
        {data && (!sources.length || (!events?.length && tab !== "订阅")) && <div className="studio-empty"><GitPullRequest size={30}/><h2>{sources.length ? "暂无事件" : "从一个仓库开始"}</h2>
          <p>{sources.length ? "新事件会自动出现在这里。也可以手动录入一条 MR 或告警。" : "接入 PR、CI 失败或团队告警，再决定哪些事件需要 Agent 持续跟进。"}</p></div>}
      </section>
      <aside>
        <div className="studio-card"><h2>处理策略</h2>
          <p><b>仅通知</b>　事件进入收件箱，不调用模型。</p>
          <p><b>只读分析</b>　每条事件交给独立任务。</p>
          <p><b>持续跟踪</b>　同仓库、同主题的事件优先续接原只读任务，忙时排队。</p>
          <small>分析结果在任务详情查看。需要执行工作流时，由你手动确认。</small>
        </div>
        <div className="studio-hint">从本机管理订阅。列表保留最近 150 条。GitHub 轮询约每分钟一次，其他平台可接入签名 Webhook。</div>
      </aside>
    </div></div>}
    {source && <StudioDialog title={secret ? "已保存订阅" : "仓库订阅"} busy={dialogBusy} close={() => !dialogBusy && close()}>
      {secret ? <><p>需要推送时，请保存下方密钥。关闭后不再显示，可以通过设置轮换。</p>
        <code>{location.origin + "/api/dev/hooks/" + secret.repo}</code><pre>{secret.value}</pre>
        {copyStatus && <p role="status">{copyStatus}</p>}
        <small>本机回环地址仅供本机调用。签名使用原始请求正文的 HMAC-SHA256。</small>
        <footer>
          <button type="button" className="btn btn-ghost" onClick={() => void copySecret(secret.value)}>复制密钥</button>
          <button type="button" className="btn btn-primary" onClick={() => { close(); select("订阅"); }}>完成</button>
        </footer>
      </> : <form onSubmit={e => { e.preventDefault(); void submitDialog("sources", { ...source, rotate }); }}>
        <label>仓库<input readOnly={dialogBusy} required placeholder="owner/repo" value={source.repo} onChange={e => !dialogBusy && edit({ ...source, repo: e.target.value.trim() })}/></label>
        {existing && <small>保存将更新同名仓库的订阅。修改名称会另建订阅。</small>}
        <label>收到新事件时<select disabled={dialogBusy} value={source.mode} onChange={e => !dialogBusy && edit({ ...source, mode: e.target.value as Source["mode"] })}>{Object.entries(modes).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
        {source.mode !== "notify" && <label>执行预设<select disabled={dialogBusy} required value={source.agent} onChange={e => !dialogBusy && edit({ ...source, agent: e.target.value })}>{agentsMenu(agents)}</select><small>将把事件正文交给该预设的模型，在配置的工作区只读分析，可能产生费用。</small></label>}
        <label className="studio-check"><input type="checkbox" aria-disabled={dialogBusy || undefined} checked={source.poll} onChange={e => !dialogBusy && edit({ ...source, poll: e.target.checked })}/>轮询 GitHub.com 的仓库事件与 Actions</label>
        <small>仅对 GitHub 仓库启用。私有仓库需在服务端配置 LIFEAGENT_GITHUB_TOKEN。请避免同时订阅同一来源的推送。</small>
        {existing && <><label className="studio-check"><input type="checkbox" aria-disabled={dialogBusy || undefined} checked={source.paused} onChange={e => !dialogBusy && edit({ ...source, paused: e.target.checked })}/>暂停接收与派发</label>
          <label className="studio-check"><input type="checkbox" aria-disabled={dialogBusy || undefined} checked={rotate} onChange={e => !dialogBusy && reset(e.target.checked)}/>轮换 Webhook 密钥（旧密钥立即失效）</label></>}
        {dialogError && <p role="alert">{dialogError}</p>}
        <footer><button type="submit" className="btn btn-primary" aria-disabled={dialogBusy || undefined}>{dialogBusy ? "正在保存…" : "保存订阅"}</button></footer>
      </form>}
    </StudioDialog>}
    {manual && <StudioDialog title="录入研发事件" busy={dialogBusy} close={() => !dialogBusy && close()}>
      <form noValidate={!manual.target.repo} onSubmit={e => {
        e.preventDefault();
        if (dialogBusyRef.current || refreshError) return;
        const target = checkRepo(manual.target, sources);
        if (!target.repo || repoField.current?.value !== target.repo) {
          repoField.current?.focus();
          repoField.current?.scrollIntoView?.({ block: "center" });
          return;
        }
        void submitDialog("manual", { ...Object.fromEntries(new FormData(e.currentTarget)), repo: target.repo, id: manual.id });
      }}>
        <label>仓库与策略<select ref={repoField} name="repo" value={manual.target.repo} disabled={dialogBusy}
          aria-required="true" aria-describedby="manual-target"
          onChange={e => input({ ...manual, target: chooseRepo(sources, e.target.value) })}>
          <option value="" disabled>请选择仓库与策略</option>
          {sources.filter(d => !d.paused).map(d => <option key={d.repo} value={d.repo}>
            {d.repo} · {modes[d.mode]}{d.agent && d.mode !== "notify" ? " · " + d.agent : ""}
          </option>)}
        </select></label>
        <p id="manual-target" role="status">{dialogBusy ? "正在提交事件…" : !sources.some(d => !d.paused)
          ? "暂无可用仓库。请在「订阅」启用仓库，或等待恢复后重新选择。"
          : manual.target.warning || `${manual.target.repo} · ${modes[manual.target.mode as Source["mode"]]}`}</p>
        <div className="studio-fields"><label>类型<select disabled={dialogBusy} name="kind">{Object.entries(kinds).map(([v, label]) => <option value={v} key={v}>{label}</option>)}</select></label>
          <label>主题标识<input readOnly={dialogBusy} required name="thread" placeholder="#123 或告警编号"/></label></div>
        <label>标题<input readOnly={dialogBusy} name="title" required maxLength={200}/></label>
        <label>事件描述<textarea readOnly={dialogBusy} name="detail" rows={5} maxLength={3500}/></label>
        <label>原文链接<input readOnly={dialogBusy} name="url" type="url" placeholder="https://"/></label>
        {dialogError && <p role="alert">{dialogError}</p>}
        {refreshError && <p role="alert">仓库信息刷新失败 · {refreshError} <button type="button" className="btn btn-ghost" onClick={() => void reload()}>重试</button></p>}
        <footer><button type="submit" className="btn btn-primary" aria-disabled={dialogBusy || !!refreshError || !manual.target.repo || undefined}>{dialogBusy ? "正在提交…" : manual.target.repo ? "按订阅策略处理" : "请先选择仓库"}</button></footer>
      </form>
    </StudioDialog>}
  </div>;
}
