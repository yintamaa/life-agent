import { useCallback, useEffect, useRef, useState } from "react";
import { GitPullRequest, Plus, Settings2 } from "lucide-react";
import { api, newOpKey, postJSON, req } from "../api";
import type { AgentPreset, Template } from "../types";
import { checkRepo, chooseRepo, type RepoTarget } from "../packages/controls/repoTarget";
import {
  createSecretGuard,
  findSubscriptionCollision,
  formatDevHash,
  parseDevHash,
  parseRepoInput,
  requestSecretClose,
  setSecretConfirmed,
  type DevTab,
  type SecretGuardState,
} from "../packages/controls/devSubscription";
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
type Action = (id: string, action: string, target?: string) => Promise<void>;
function EventRow({ e, agents, flows, act, peek }: { e: Dev; agents: AgentPreset[]; flows: Template[]; act: Action; peek: (id: string) => void }) {
  const [agent, choose] = useState("");
  const [flow, pick] = useState("");
  const idle = !e.run && e.state !== "sending" && e.state !== "archived";
  return <article className="studio-card">
    <div className="studio-meta"><span>{kinds[e.kind]}</span><b>{e.repo} · {e.thread}</b><small>{stamp(e.created)}</small></div>
    <h2>{e.title}</h2>
    {e.detail && <details><summary>查看事件内容</summary><div className="studio-body">{e.detail}</div></details>}
    <div className="studio-meta"><small>{states[e.state]} {e.agent} {e.task_state}</small>
      {e.url && <a href={e.url} target="_blank" rel="noopener noreferrer">查看来源 ↗</a>}
      {e.task_state && <button className="btn btn-ghost btn-sm" onClick={() => peek(e.task)}>查看分析</button>}
      {e.run && <a href={"#/agents?run=" + encodeURIComponent(e.run)}>工作流记录</a>}
    </div>
    {e.state==="sending" && <p>正在核对投递。若服务曾中断，请先核对任务记录，避免重复执行。</p>}
    {e.problem && <p role="alert">{e.problem}</p>}
    {idle && <footer>
      {(e.state === "notice" || e.state === "failed") && agents.length > 0 && <>
        <select aria-label="只读 Agent" value={agent} onChange={v => choose(v.target.value)}>{agentsMenu(agents)}</select>
        <button className="btn btn-ghost" disabled={!agent} onClick={() => act(e.id, "analyze", agent)}>开始分析</button>
      </>}
      {e.state !== "queued" && flows.length > 0 && <>
        <select aria-label="工作流" value={flow} onChange={v => pick(v.target.value)}><option value="">选择工作流</option>{flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
        <button className="btn btn-ghost" disabled={!flow} onClick={() => confirm("将该事件原文交给「" + flows.find(f => f.id === flow)?.name + "」？工作流按已有权限执行，可能写入文件。") && act(e.id, "workflow", flow)}>运行工作流</button>
      </>}
      <button className="btn btn-quiet" onClick={() => act(e.id, "archive")}>{e.state === "queued" ? "取消排队" : "归档"}</button>
    </footer>}
  </article>;
}

export function DeveloperPage({ onPeek }: { onPeek: (id: string) => void }) {
  const [data, set] = useState<{sources: Source[]; events: Dev[]}>();
  const [agents, presets] = useState<AgentPreset[]>([]);
  const [flows, templates] = useState<Template[]>([]);
  const [agentsError, setAgentsError] = useState("");
  const [flowsError, setFlowsError] = useState("");
  const [metaLoading, setMetaLoading] = useState(false);
  const [source, edit] = useState<Source>();
  const [originRepo, setOriginRepo] = useState<string | null>(null);
  const [repoTouched, setRepoTouched] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [secretGuard, setSecretGuard] = useState<SecretGuardState>();
  const [copyNote, setCopyNote] = useState("");
  const [manual, input] = useState<{ id: string; target: RepoTarget }>();
  const repoField = useRef<HTMLSelectElement>(null);
  const repoInputRef = useRef<HTMLInputElement>(null);
  const repoFilterRef = useRef<HTMLSelectElement>(null);
  const secretReturnRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const request = useRef(0);
  const applied = useRef(0);
  const [tab, select] = useState<DevTab>(() => parseDevHash(location.hash).tab);
  const [error, fail] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [busy, lock] = useState(false);
  const [rotate, reset] = useState(false);
  const [repo, filter] = useState("");

  const selectTab = useCallback((next: DevTab) => {
    select(next);
    const targetHash = formatDevHash(location.hash, next);
    if (targetHash !== location.hash) {
      history.replaceState(history.state, "", targetHash);
    }
  }, []);

  useEffect(() => {
    const syncTab = () => {
      if (!location.hash.startsWith("#/dev")) return;
      select(parseDevHash(location.hash).tab);
    };
    window.addEventListener("hashchange", syncTab);
    window.addEventListener("popstate", syncTab);
    return () => {
      window.removeEventListener("hashchange", syncTab);
      window.removeEventListener("popstate", syncTab);
    };
  }, []);

  const loadMeta = useCallback(async () => {
    setMetaLoading(true);
    try {
      await Promise.all([
        api.agents()
          .then(a => { presets(a.filter(p => p.runtime !== "agy")); setAgentsError(""); })
          .catch(e => { setAgentsError((e as Error).message || "加载预设失败"); }),
        api.templates()
          .then(a => { templates(a.filter(f => f.kind === "workflow")); setFlowsError(""); })
          .catch(e => { setFlowsError((e as Error).message || "加载工作流失败"); }),
      ]);
    } finally {
      setMetaLoading(false);
    }
  }, []);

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
    void loadMeta();
    const id = setInterval(() => void reload(), 8000);
    return () => clearInterval(id);
  }, [reload, loadMeta]);

  const openCreateSource = () => {
    setOriginRepo(null);
    setRepoTouched(false);
    setConfirmOverwrite(false);
    setSecretGuard(undefined);
    setCopyNote("");
    reset(false);
    fail("");
    edit(blank);
  };

  const openEditSource = (d: Source) => {
    setOriginRepo(d.repo);
    setRepoTouched(false);
    setConfirmOverwrite(false);
    setSecretGuard(undefined);
    setCopyNote("");
    reset(false);
    fail("");
    edit({ ...d });
  };

  const close = () => {
    edit(undefined);
    setOriginRepo(null);
    setRepoTouched(false);
    setConfirmOverwrite(false);
    input(undefined);
    setSecretGuard(undefined);
    setCopyNote("");
    reset(false);
    fail("");
  };

  const finishSecret = () => {
    close();
    selectTab("订阅");
  };

  const attemptCloseSecret = () => {
    if (!secretGuard) return close();
    const verdict = requestSecretClose(secretGuard);
    if (verdict.allow) {
      finishSecret();
      return;
    }
    setSecretGuard(verdict.next);
    requestAnimationFrame(() => secretReturnRef.current?.focus());
  };

  async function copySecret(value: string) {
    try {
      if (!navigator.clipboard?.writeText) throw Error("unavailable");
      await navigator.clipboard.writeText(value);
      setCopyNote("已复制完整密钥。请粘贴保存后再勾选下方确认。");
    } catch {
      setCopyNote("无法自动复制，请手动全选下方密钥并复制。");
    }
  }

  async function post(path: string, body: unknown, savedRepo = "") {
    if (busyRef.current) return;
    busyRef.current = true;
    lock(true); fail("");
    try {
      const r = await postJSON<{secret?: string}>("/api/dev/" + path, body, admin);
      if (r.secret) {
        setSecretGuard(createSecretGuard(savedRepo || source?.repo || "", r.secret));
        setCopyNote("");
      } else {
        close();
        if (path === "manual") { selectTab("事件"); filter(""); }
      }
      await reload();
    } catch (e) {
      fail((e as Error).message);
      if (path === "manual") await reload();
    } finally {
      busyRef.current = false;
      lock(false);
    }
  }

  const sources = data?.sources || [];
  const events = data?.events.filter(e => (tab === "归档") === (e.state === "archived") && (!repo || e.repo === repo));
  const isEditing = originRepo !== null;
  const repoCheck = source && !isEditing ? parseRepoInput(source.repo) : null;
  const collision = source && !isEditing && repoCheck?.valid
    ? findSubscriptionCollision(repoCheck.normalized, originRepo, sources)
    : undefined;
  const staleAgent = !!(source && source.mode !== "notify" && source.agent && !agentsError && !agents.some(a => a.name === source.agent));
  const metaError = agentsError || flowsError;

  return <div className="page studio">
    <header className="page-head">
      <div className="page-title-row"><h1>研发自动化</h1><button type="button" className="btn btn-primary" onClick={openCreateSource}><Plus size={15}/>接入仓库</button></div>
      <div className="tabs">{(["事件", "Meego 交付", "归档", "订阅"] as DevTab[]).map(t => <button type="button" key={t} className={"tab" + (t === tab ? " is-active" : "")} onClick={() => selectTab(t)}>{t}</button>)}</div>
    </header>
    {tab === "Meego 交付" ? <Deliveries peek={onPeek} /> : <div className="studio-scroll"><div className="studio-grid">
      <section>
        {refreshError && <p role="alert">刷新研发数据失败 · {refreshError} <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>重试</button></p>}
        {metaError && tab !== "订阅" && <p role="alert">未能加载{agentsError && flowsError ? "预设与工作流" : agentsError ? "执行预设" : "工作流"} · {metaError} <button type="button" className="btn btn-ghost btn-sm" aria-disabled={metaLoading || undefined} onClick={() => { if (!metaLoading) void loadMeta(); }}>{metaLoading ? "重试中…" : "重试加载"}</button></p>}
        {error && !source && !manual && <p role="alert">{error}</p>}
        {tab === "订阅" ? sources.map(d => <article key={d.repo} className="studio-card">
          <div className="studio-row"><h2>{d.repo}</h2><button type="button" className="btn btn-ghost" onClick={() => openEditSource(d)}><Settings2 size={14}/>设置</button></div>
          <p>{d.paused ? "已暂停" : modes[d.mode]} · {d.agent} {d.poll ? "GitHub 轮询" : "Webhook / 手动录入"}</p>
          <small>{d.poll && d.checked ? "上次检查 " + stamp(d.checked) : "/api/dev/hooks/" + d.repo}</small>
          {d.poll && d.problem && <p role="alert">{d.problem}</p>}
        </article>) : <>
          {!!sources.length && <div className="studio-row studio-filter">
            <select ref={repoFilterRef} aria-label="筛选仓库" value={repo} onChange={e => filter(e.target.value)}><option value="">全部仓库</option>
              {repo && !sources.some(d => d.repo === repo) && <option disabled value={repo}>{repo} · 不可用</option>}
              {sources.map(s => <option key={s.repo}>{s.repo}</option>)}</select>
            <button type="button" className="btn btn-ghost" disabled={sources.every(d => d.paused)} onClick={() => input({ id: newOpKey(), target: chooseRepo(sources, repo) })}>录入事件</button>
          </div>}
          {events?.map(e => <EventRow e={e} key={e.id} agents={agents} flows={flows} peek={onPeek} act={(id, action, target) => post("events/" + id, { action, target })}/>)}
        </>}
        {data && (!sources.length || (!events?.length && tab !== "订阅")) && <div className="studio-empty"><GitPullRequest size={30}/>
          <h2>{!sources.length ? "从一个仓库开始" : repo ? `「${repo}」暂无${tab === "归档" ? "归档" : ""}事件` : tab === "归档" ? "暂无归档事件" : "暂无事件"}</h2>
          <p>{!sources.length ? "接入 PR、CI 失败或团队告警，再决定哪些事件需要 Agent 持续跟进。"
            : repo ? "当前仅显示该仓库的事件，可切换回全部仓库查看其他事件。"
            : "新事件会自动出现在这里。也可以手动录入一条 MR 或告警。"}</p>
          {sources.length > 0 && repo && tab !== "订阅" && <div className="studio-empty-actions">
            <button type="button" className="btn btn-ghost" onClick={() => { filter(""); requestAnimationFrame(() => repoFilterRef.current?.focus()); }}>显示全部仓库</button>
          </div>}
        </div>}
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
    {source && <StudioDialog title={secretGuard ? "已保存订阅" : isEditing ? "编辑仓库订阅" : "仓库订阅"} close={() => {
      if (busy) return;
      if (secretGuard) attemptCloseSecret();
      else close();
    }}>
      {secretGuard ? <div className="studio-secret">
        <p>需要推送时，请妥善保存下方密钥。关闭后不再显示，如需使用只能重新轮换。</p>
        <code>{location.origin + "/api/dev/hooks/" + secretGuard.repo}</code>
        <pre>{secretGuard.value}</pre>
        <div className="studio-secret-tools">
          <button type="button" className="btn btn-ghost" onClick={() => void copySecret(secretGuard.value)}>复制完整密钥</button>
          {copyNote && <small role="status">{copyNote}</small>}
        </div>
        <label className="studio-check">
          <input type="checkbox" checked={secretGuard.confirmed} onChange={e => setSecretGuard(s => s ? setSecretConfirmed(s, e.target.checked) : s)}/>
          我已妥善保存此密钥，关闭后不再显示
        </label>
        <small>本机回环地址仅供本机调用。签名使用原始请求正文的 HMAC-SHA256。</small>
        {secretGuard.confirmClose && <div className="studio-confirm" role="region" aria-label="确认关闭密钥">
          <span>尚未确认已保存密钥。关闭后将无法再次查看，如需使用只能重新轮换。</span>
          <button type="button" ref={secretReturnRef} className="btn btn-primary" onClick={() => setSecretGuard(s => s ? { ...s, confirmClose: false } : s)}>返回保存</button>
          <button type="button" className="btn btn-quiet" onClick={finishSecret}>仍要关闭</button>
        </div>}
        <footer>
          <button type="button" className="btn btn-primary" aria-disabled={!secretGuard.confirmed || undefined} onClick={attemptCloseSecret}>完成</button>
        </footer>
      </div> : <form noValidate onSubmit={e => {
        e.preventDefault();
        if (busyRef.current) return;
        const targetRepo = isEditing ? originRepo! : (repoCheck?.normalized ?? "");
        if (!isEditing && !repoCheck?.valid) {
          setRepoTouched(true);
          fail(repoCheck?.error || "请输入 owner/repo 格式的仓库名称");
          repoInputRef.current?.focus();
          return;
        }
        if (collision && !confirmOverwrite) {
          fail("该仓库已有订阅，请先勾选确认覆盖或转为编辑该订阅。");
          return;
        }
        if (source.mode !== "notify" && (!source.agent || staleAgent)) {
          fail(agentsError ? "执行预设尚未加载，请先重试加载预设。" : "请选择可用的执行预设，或将策略切换为「仅通知」。");
          return;
        }
        void post("sources", { ...source, repo: targetRepo, rotate }, targetRepo);
      }}>
        <label>仓库<input
          ref={repoInputRef}
          required
          readOnly={isEditing || busy}
          aria-readonly={isEditing || undefined}
          placeholder="owner/repo"
          value={source.repo}
          onBlur={() => { if (!isEditing && source.repo.trim()) setRepoTouched(true); }}
          onChange={e => {
            if (isEditing || busy) return;
            setConfirmOverwrite(false);
            fail("");
            edit({ ...source, repo: e.target.value });
          }}
        /></label>
        {isEditing && <small>编辑订阅时仓库名不可修改。如需迁移到新仓库，请另行「接入仓库」并暂停当前订阅。</small>}
        {!isEditing && repoCheck?.suggestion && <div className="studio-suggest" role="status">
          <span>检测到仓库地址，建议使用 <code>{repoCheck.suggestion}</code></span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
            edit({ ...source, repo: repoCheck.suggestion! });
            setRepoTouched(false);
            setConfirmOverwrite(false);
            fail("");
            repoInputRef.current?.focus();
          }}>改为 {repoCheck.suggestion}</button>
        </div>}
        {!isEditing && repoTouched && repoCheck?.error && !repoCheck.suggestion && <p role="alert">{repoCheck.error}</p>}
        {collision && <div className="studio-warn" role="status">
          <p>已存在 <b>{collision.repo}</b>（{collision.paused ? "已暂停" : modes[collision.mode]}{collision.agent && collision.mode !== "notify" ? " · " + collision.agent : ""}）。直接保存将覆盖该订阅配置。</p>
          <div className="studio-warn-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEditSource(collision)}>转为编辑该订阅</button>
            <label className="studio-check"><input type="checkbox" checked={confirmOverwrite} onChange={e => { setConfirmOverwrite(e.target.checked); fail(""); }}/>确认覆盖已有订阅配置</label>
          </div>
        </div>}
        <label>收到新事件时<select disabled={busy} value={source.mode} onChange={e => { fail(""); edit({ ...source, mode: e.target.value as Source["mode"] }); }}>{Object.entries(modes).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
        {source.mode !== "notify" && <label>执行预设<select disabled={busy} required value={source.agent} onChange={e => { fail(""); edit({ ...source, agent: e.target.value }); }}>
          {staleAgent && <option value={source.agent}>{source.agent} · 已失效（请改选）</option>}
          {agentsMenu(agents)}
        </select>
          <small>将把事件正文交给该预设的模型，在配置的工作区只读分析，可能产生费用。</small>
          {staleAgent && <small className="studio-inline-warn">原预设「{source.agent}」当前不可用，请改选可用预设或切换为「仅通知」后再保存。</small>}
          {agentsError && <p role="alert">加载执行预设失败 · {agentsError} <button type="button" className="btn btn-ghost btn-sm" aria-disabled={metaLoading || undefined} onClick={() => { if (!metaLoading) void loadMeta(); }}>{metaLoading ? "重试中…" : "重试加载预设"}</button></p>}
        </label>}
        <label className="studio-check"><input type="checkbox" disabled={busy} checked={source.poll} onChange={e => edit({ ...source, poll: e.target.checked })}/>轮询 GitHub.com 的仓库事件与 Actions</label>
        <small>仅对 GitHub 仓库启用。私有仓库需在服务端配置 LIFEAGENT_GITHUB_TOKEN。请避免同时订阅同一来源的推送。</small>
        {isEditing && <><label className="studio-check"><input type="checkbox" disabled={busy} checked={source.paused} onChange={e => edit({ ...source, paused: e.target.checked })}/>暂停接收与派发</label>
          <label className="studio-check"><input type="checkbox" disabled={busy} checked={rotate} onChange={e => reset(e.target.checked)}/>轮换 Webhook 密钥（旧密钥立即失效）</label></>}
        {error && <p role="alert">{error}</p>}
        <footer><button type="submit" className="btn btn-primary" aria-disabled={busy || (!!collision && !confirmOverwrite) || undefined}>{busy ? "正在保存…" : collision ? "确认覆盖并保存" : "保存订阅"}</button></footer>
      </form>}
    </StudioDialog>}
    {manual && <StudioDialog title="录入研发事件" close={() => !busy && close()}>
      <form noValidate={!manual.target.repo} onSubmit={e => {
        e.preventDefault();
        if (busyRef.current || refreshError) return;
        const target = checkRepo(manual.target, sources);
        if (!target.repo || repoField.current?.value !== target.repo) {
          repoField.current?.focus();
          repoField.current?.scrollIntoView?.({ block: "center" });
          return;
        }
        void post("manual", { ...Object.fromEntries(new FormData(e.currentTarget)), repo: target.repo, id: manual.id });
      }}>
        <label>仓库与策略<select ref={repoField} name="repo" value={manual.target.repo} disabled={busy}
          aria-required="true" aria-describedby="manual-target"
          onChange={e => input({ ...manual, target: chooseRepo(sources, e.target.value) })}>
          <option value="" disabled>请选择仓库与策略</option>
          {sources.filter(d => !d.paused).map(d => <option key={d.repo} value={d.repo}>
            {d.repo} · {modes[d.mode]}{d.agent && d.mode !== "notify" ? " · " + d.agent : ""}
          </option>)}
        </select></label>
        <p id="manual-target" role="status">{busy ? "正在提交事件…" : !sources.some(d => !d.paused)
          ? "暂无可用仓库。请在「订阅」启用仓库，或等待恢复后重新选择。"
          : manual.target.warning || `${manual.target.repo} · ${modes[manual.target.mode as Source["mode"]]}`}</p>
        <div className="studio-fields"><label>类型<select disabled={busy} name="kind">{Object.entries(kinds).map(([v, label]) => <option value={v} key={v}>{label}</option>)}</select></label>
          <label>主题标识<input readOnly={busy} required name="thread" placeholder="#123 或告警编号"/></label></div>
        <label>标题<input readOnly={busy} name="title" required maxLength={200}/></label>
        <label>事件描述<textarea readOnly={busy} name="detail" rows={5} maxLength={3500}/></label>
        <label>原文链接<input readOnly={busy} name="url" type="url" placeholder="https://"/></label>
        {error && <p role="alert">{error}</p>}
        {refreshError && <p role="alert">仓库信息刷新失败 · {refreshError} <button type="button" className="btn btn-ghost" onClick={() => void reload()}>重试</button></p>}
        <footer><button type="submit" className="btn btn-primary" disabled={!!refreshError} aria-disabled={busy || !!refreshError || !manual.target.repo}>{busy ? "正在提交…" : manual.target.repo ? "按订阅策略处理" : "请先选择仓库"}</button></footer>
      </form>
    </StudioDialog>}
  </div>;
}
