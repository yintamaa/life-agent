import { tr } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { useCallback, useEffect, useRef, useState } from "react";
import { GitPullRequest, Plus, Settings2 } from "lucide-react";
import { api, newOpKey, postJSON, req } from "../api";
import type { AgentPreset, Template } from "../types";
import { checkRepo, chooseRepo, type RepoTarget } from "../packages/controls/repoTarget";
import { Deliveries } from "./Deliveries";
import { admin, stamp, StudioDialog } from "./Knowledge";

const modes = { notify: "仅通知", advise: "只读分析", agent: "持续跟踪" };
const states = { notice: "未处理", queued: "等待派发", sending: "核对投递", sent: "已交给 Agent", failed: "投递失败", archived: "已归档" };
const kinds = { pr: "PR", mr: "MR", ci: "CI 失败", mention: "评论", issue: "Issue", alert: "告警", release: "发布" };
type Source = { repo: string; mode: keyof typeof modes; agent: string; paused: boolean; poll: boolean; checked?: number; problem?: string };
type Dev = { id: string; repo: string; thread: string; title: string; detail: string; kind: keyof typeof kinds; url: string; task: string; task_state: string; run: string; state: keyof typeof states; created: number; problem: string; agent: string };
const blank: Source = { repo: "", mode: "notify", agent: "", paused: false, poll: false };
function agentsMenu(agents: AgentPreset[]) {
  return <><option value="">{tr("选只读 Agent")}</option>{agents.map(a => <option value={a.name} key={a.name}>{a.title || a.name}{a.available ? "" : " " + tr("· 离线")}</option>)}</>;
}
type Action = (id: string, action: string, target?: string) => Promise<void>;
function EventRow({ e, agents, flows, act, peek }: { e: Dev; agents: AgentPreset[]; flows: Template[]; act: Action; peek: (id: string) => void }) {
  const [agent, choose] = useState("");
  const [flow, pick] = useState("");
  const idle = !e.run && e.state !== "sending" && e.state !== "archived";
  return <article className="studio-card">
    <div className="studio-meta"><span>{tr(kinds[e.kind])}</span><b>{e.repo} · {e.thread}</b><small>{stamp(e.created)}</small></div>
    <h2>{e.title}</h2>
    {e.detail && <details><summary>{tr("查看事件内容")}</summary><div className="studio-body">{e.detail}</div></details>}
    <div className="studio-meta"><small>{tr(states[e.state])} {e.agent} {e.task_state}</small>
      {e.url && <a href={e.url} target="_blank" rel="noopener noreferrer">{tr("查看来源 ↗")}</a>}
      {e.task_state && <button className="btn btn-ghost btn-sm" onClick={() => peek(e.task)}>{tr("查看分析")}</button>}
      {e.run && <a href={"#/agents?run=" + encodeURIComponent(e.run)}>{tr("工作流记录")}</a>}
    </div>
    {e.state==="sending" && <p>{tr("正在核对投递。若服务曾中断，请先核对任务记录，避免重复执行。")}</p>}
    {e.problem && <p role="alert">{e.problem}</p>}
    {idle && <footer>
      {(e.state === "notice" || e.state === "failed") && agents.length > 0 && <>
        <select aria-label={tr("只读 Agent")} value={agent} onChange={v => choose(v.target.value)}>{agentsMenu(agents)}</select>
        <button className="btn btn-ghost" disabled={!agent} onClick={() => act(e.id, "analyze", agent)}>{tr("开始分析")}</button>
      </>}
      {e.state !== "queued" && flows.length > 0 && <>
        <select aria-label={tr("工作流")} value={flow} onChange={v => pick(v.target.value)}><option value="">{tr("选择工作流")}</option>{flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
        <button className="btn btn-ghost" disabled={!flow} onClick={() => confirm(tr("将该事件原文交给「{0}」？工作流按已有权限执行，可能写入文件。", flows.find(f => f.id === flow)?.name)) && act(e.id, "workflow", flow)}>{tr("运行工作流")}</button>
      </>}
      <button className="btn btn-quiet" onClick={() => act(e.id, "archive")}>{e.state === "queued" ? tr("取消排队") : tr("归档")}</button>
    </footer>}
  </article>;
}

export function DeveloperPage({ onPeek }: { onPeek: (id: string) => void }) {
  const [data, set] = useState<{sources: Source[]; events: Dev[]}>();
  const [agents, presets] = useState<AgentPreset[]>([]);
  const [flows, templates] = useState<Template[]>([]);
  const [source, edit] = useState<Source>();
  const [secret, key] = useState("");
  const [manual, input] = useState<{ id: string; target: RepoTarget }>();
  const repoField = useRef<HTMLSelectElement>(null);
  const request = useRef(0);
  const applied = useRef(0);
  const [tab, select] = useState(location.hash.includes("delivery=") ? "Meego 交付" : "事件");
  const [error, fail] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [busy, lock] = useState(false);
  const [rotate, reset] = useState(false);
  const [repo, filter] = useState("");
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
        const target = checkRepo(draft.target, next.sources || [], tr);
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
    reload();
    api.agents().then(a => presets(a.filter(p => p.runtime !== "agy"))).catch(() => {});
    api.templates().then(a => templates(a.filter(f => f.kind === "workflow"))).catch(() => {});
    const id = setInterval(reload, 8000); return () => clearInterval(id);
  }, [reload]);
  const close = () => { edit(undefined); input(undefined); key(""); reset(false); fail(""); };
  async function post(path: string, body: unknown) {
    if (busy) return;
    lock(true); fail("");
    try {
      const r = await postJSON<{secret?: string}>("/api/dev/" + path, body, admin);
      if (r.secret) key(r.secret);
      else { close(); if (path === "manual") { select("事件"); filter(""); } }
      await reload();
    } catch (e) {
      fail((e as Error).message);
      if (path === "manual") await reload();
    } finally { lock(false); }
  }
  const sources = data?.sources || [];
  const events = data?.events.filter(e => (tab === "归档") === (e.state === "archived") && (!repo || e.repo === repo));
  const existing = sources.some(d => d.repo === source?.repo);
  return <div className="page studio">
    <header className="page-head">
      <div className="page-title-row"><h1>{tr("研发自动化")}</h1><button className="btn btn-primary" onClick={() => edit(blank)}><Plus size={15}/>{tr("接入仓库")}</button><DeskActions/></div>
      <div className="tabs">{["事件", "Meego 交付", "归档", "订阅"].map(t => <button key={t} className={"tab" + (t === tab ? " is-active" : "")} onClick={() => select(t)}>{tr(t)}</button>)}</div>
    </header>
    {tab === "Meego 交付" ? <Deliveries peek={onPeek} /> : <div className="studio-scroll"><div className="studio-grid">
      <section>
        {refreshError && <p role="alert">{tr("刷新研发数据失败 ·")} {refreshError}</p>}
        {error && <p role="alert">{error}</p>}
        {tab === "订阅" ? sources.map(d => <article key={d.repo} className="studio-card">
          <div className="studio-row"><h2>{d.repo}</h2><button className="btn btn-ghost" onClick={() => edit(d)}><Settings2 size={14}/>{tr("设置")}</button></div>
          <p>{d.paused ? tr("已暂停") : tr(modes[d.mode])} · {d.agent} {d.poll ? tr("GitHub 轮询") : tr("Webhook / 手动录入")}</p>
          <small>{d.poll && d.checked ? tr("上次检查") + " " + stamp(d.checked) : "/api/dev/hooks/" + d.repo}</small>
          {d.poll && d.problem && <p role="alert">{d.problem}</p>}
        </article>) : <>
          {!!sources.length && <div className="studio-row studio-filter">
            <select aria-label={tr("筛选仓库")} value={repo} onChange={e => filter(e.target.value)}><option value="">{tr("全部仓库")}</option>
              {repo && !sources.some(d => d.repo === repo) && <option disabled value={repo}>{repo} {tr("· 不可用")}</option>}
              {sources.map(s => <option key={s.repo}>{s.repo}</option>)}</select>
            <button className="btn btn-ghost" disabled={sources.every(d => d.paused)} onClick={() => input({ id: newOpKey(), target: chooseRepo(sources, repo, tr) })}>{tr("录入事件")}</button>
          </div>}
          {events?.map(e => <EventRow e={e} key={e.id} agents={agents} flows={flows} peek={onPeek} act={(id, action, target) => post("events/" + id, { action, target })}/>)}
        </>}
        {data && (!sources.length || (!events?.length && tab !== "订阅")) && <div className="studio-empty"><GitPullRequest size={30}/><h2>{sources.length ? tr("暂无事件") : tr("从一个仓库开始")}</h2>
          <p>{sources.length ? tr("新事件会自动出现在这里。也可以手动录入一条 MR 或告警。") : tr("接入 PR、CI 失败或团队告警，再决定哪些事件需要 Agent 持续跟进。")}</p></div>}
      </section>
      <aside>
        <div className="studio-card"><h2>{tr("处理策略")}</h2>
          <p><b>{tr("仅通知")}</b>　{tr("事件进入收件箱，不调用模型。")}</p>
          <p><b>{tr("只读分析")}</b>　{tr("每条事件交给独立任务。")}</p>
          <p><b>{tr("持续跟踪")}</b>　{tr("同仓库、同主题的事件优先续接原只读任务，忙时排队。")}</p>
          <small>{tr("分析结果在任务详情查看。需要执行工作流时，由你手动确认。")}</small>
        </div>
        <div className="studio-hint">{tr("从本机管理订阅。列表保留最近 150 条。GitHub 轮询约每分钟一次，其他平台可接入签名 Webhook。")}</div>
      </aside>
    </div></div>}
    {source && <StudioDialog title={secret ? tr("已保存订阅") : tr("仓库订阅")} close={() => !busy && close()}>
      {secret ? <><p>{tr("需要推送时，请保存下方密钥。关闭后不再显示，可以通过设置轮换。")}</p>
        <code>{location.origin + "/api/dev/hooks/" + source.repo}</code><pre>{secret}</pre>
        <small>{tr("本机回环地址仅供本机调用。签名使用原始请求正文的 HMAC-SHA256。")}</small>
        <footer><button className="btn btn-primary" onClick={() => {close(); select("订阅");}}>{tr("完成")}</button></footer>
      </> : <form onSubmit={e => {e.preventDefault();post("sources", { ...source, rotate });}}>
        <label>{tr("仓库")}<input required placeholder="owner/repo" value={source.repo} onChange={e => edit({...source, repo: e.target.value.trim()})}/></label>
        {existing && <small>{tr("保存将更新同名仓库的订阅。修改名称会另建订阅。")}</small>}
        <label>{tr("收到新事件时")}<select value={source.mode} onChange={e => edit({...source, mode: e.target.value as Source["mode"]})}>{Object.entries(modes).map(([v,label]) => <option key={v} value={v}>{tr(label)}</option>)}</select></label>
        {source.mode !== "notify" && <label>{tr("执行预设")}<select required value={source.agent} onChange={e => edit({...source, agent: e.target.value})}>{agentsMenu(agents)}</select><small>{tr("将把事件正文交给该预设的模型，在配置的工作区只读分析，可能产生费用。")}</small></label>}
        <label className="studio-check"><input type="checkbox" checked={source.poll} onChange={e => edit({...source, poll: e.target.checked})}/>{tr("轮询 GitHub.com 的仓库事件与 Actions")}</label>
        <small>{tr("仅对 GitHub 仓库启用。私有仓库需在服务端配置 LIFEAGENT_GITHUB_TOKEN。请避免同时订阅同一来源的推送。")}</small>
        {existing && <><label className="studio-check"><input type="checkbox" checked={source.paused} onChange={e => edit({...source, paused:e.target.checked})}/>{tr("暂停接收与派发")}</label>
          <label className="studio-check"><input type="checkbox" checked={rotate} onChange={e => reset(e.target.checked)}/>{tr("轮换 Webhook 密钥（旧密钥立即失效）")}</label></>}
        {error && <p role="alert">{error}</p>}
        <footer><button className="btn btn-primary" disabled={busy}>{tr("保存订阅")}</button></footer>
      </form>}
    </StudioDialog>}
    {manual && <StudioDialog title={tr("录入研发事件")} close={() => !busy && close()}>
      <form noValidate={!manual.target.repo} onSubmit={e => {
        e.preventDefault();
        if (busy || refreshError) return;
        const target = checkRepo(manual.target, sources, tr);
        if (!target.repo || repoField.current?.value !== target.repo) {
          repoField.current?.focus();
          repoField.current?.scrollIntoView?.({ block: "center" });
          return;
        }
        post("manual", { ...Object.fromEntries(new FormData(e.currentTarget)), repo: target.repo, id: manual.id });
      }}>
        <label>{tr("仓库与策略")}<select ref={repoField} name="repo" value={manual.target.repo} disabled={busy}
          aria-required="true" aria-describedby="manual-target"
          onChange={e => input({ ...manual, target: chooseRepo(sources, e.target.value, tr) })}>
          <option value="" disabled>{tr("请选择仓库与策略")}</option>
          {sources.filter(d => !d.paused).map(d => <option key={d.repo} value={d.repo}>
            {d.repo} · {tr(modes[d.mode])}{d.agent && d.mode !== "notify" ? " · " + d.agent : ""}
          </option>)}
        </select></label>
        <p id="manual-target" role="status">{busy ? tr("正在提交事件…") : !sources.some(d => !d.paused)
          ? tr("暂无可用仓库。请在「订阅」启用仓库，或等待恢复后重新选择。")
          : manual.target.warning || `${manual.target.repo} · ${tr(modes[manual.target.mode as Source["mode"]])}`}</p>
        <div className="studio-fields"><label>{tr("类型")}<select disabled={busy} name="kind">{Object.entries(kinds).map(([v,label])=><option value={v} key={v}>{tr(label)}</option>)}</select></label>
          <label>{tr("主题标识")}<input readOnly={busy} required name="thread" placeholder={tr("#123 或告警编号")}/></label></div>
        <label>{tr("标题")}<input readOnly={busy} name="title" required maxLength={200}/></label>
        <label>{tr("事件描述")}<textarea readOnly={busy} name="detail" rows={5} maxLength={3500}/></label>
        <label>{tr("原文链接")}<input readOnly={busy} name="url" type="url" placeholder="https://"/></label>
        {error && <p role="alert">{error}</p>}
        {refreshError && <p role="alert">{tr("仓库信息刷新失败 ·")} {refreshError} <button type="button" className="btn btn-ghost" onClick={reload}>{tr("重试")}</button></p>}
        <footer><button className="btn btn-primary" disabled={!!refreshError} aria-disabled={busy || !!refreshError || !manual.target.repo}>{busy ? tr("正在提交…") : manual.target.repo ? tr("按订阅策略处理") : tr("请先选择仓库")}</button></footer>
      </form>
    </StudioDialog>}
  </div>;
}
