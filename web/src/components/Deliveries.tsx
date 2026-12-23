import { tr } from "@life-agent/language/locale";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Circle, CircleDot } from "lucide-react";
import { postJSON, req } from "../api";
import type { WorkflowRun } from "../types";
import { admin } from "./Knowledge";
import { Md } from "../lib/md";
import "./deliveries.css";

type Profile = { agent: string; meegle?: boolean; project_slug?: string; project?: string; repo?: string; target?: string; test: string[] };
type Data = { profiles: Profile[] | null; runs: WorkflowRun[] | null };
const path = "/api/dev/deliveries";
const state: Record<string, string> = { running: "进行中", waiting: "等你确认", failed: "需要处理", done: "已完成", cancelled: "已取消" };

function DeliveryRun({ r, busy, peek, post }: {
  r: WorkflowRun; busy: boolean; peek: (id: string) => void;
  post: (body: object, id: string) => Promise<boolean>;
}) {
  const d = r.delivery!;
  const [feedback, write] = useState("");
  const [mr, bind] = useState("");
  const step = r.steps[r.current];
  const waiting = r.state === "waiting", failed = r.state === "failed";
  const binding = failed && d.pending === "create";
  const active = waiting || failed || r.state === "running";
  const merge = waiting && !!d.mr;
  const canRevise = (waiting || failed) && r.current > 0 && !d.pending && (!d.repo || r.steps.slice(r.current).some(s => s.confirm));
  const act = async (action: string) => {
    if (await post({ action, revision: r.revision, feedback, head: d.tested, mr: binding ? Number(mr) : d.mr }, r.id)) {
      write(""); bind("");
    }
  };
  return <article className="studio-card delivery-run">
    <div className="studio-meta"><span>{tr(state[r.state])}</span><b>{r.name}</b><small>{d.profile}</small>
      {d.url && <a href={d.url} target="_blank" rel="noopener noreferrer">{tr("查看合并请求 #")}{d.mr} ↗</a>}
    </div>
    <h2>{active ? step.instruction : r.state === "cancelled" ? tr("交付已停止") : d.repo ? tr("已核验合入结果") : tr("本地验证完成")}</h2>
    <small>{d.repo ? d.repo + " → " + d.target : tr("本地验证 · 不推送")} · {r.current}/{r.steps.length} {tr("步")}</small>
    <progress value={r.current} max={r.steps.length} />
    <details open={active}><summary>{tr("交付步骤与产物")}</summary>
      <ol>{r.steps.map((s, i) => {
        const Icon = i < r.current ? Check : i === r.current ? CircleDot : Circle;
        return <li key={i} aria-current={i === r.current && active ? "step" : undefined}>
          <Icon size={15} aria-hidden="true"/><div>
            <div className="studio-meta"><b>{s.instruction}</b>
              {i === 1 && s.output && <a download={"meego-" + d.item + ".md"} href={"data:text/markdown;charset=utf-8," + encodeURIComponent(s.output)}>{tr("下载方案")}</a>}
              {s.task_id && <button className="btn btn-sm btn-quiet" onClick={() => peek(s.task_id!)}>{tr("打开任务")}</button>}
              {s.previous?.map((id, j) => <button key={id} className="btn btn-sm btn-quiet" onClick={() => peek(id)}>{tr("尝试")} {j+1}</button>)}
            </div>
            {s.output && <details key={String(waiting || failed)} open={i === r.current || (waiting && !merge && i > 0) || (merge && i >= r.current - 4)}>
              <summary>{i === 1 ? tr("技术方案") : tr("查看结果")}</summary>
              <div className="studio-body"><Md text={s.output} session={s.task_id}/></div>
            </details>}
          </div>
        </li>;
      })}</ol>
    </details>
    <small>{tr("分支")} {d.branch}</small>
    {d.head && <p className="delivery-sha">{d.head === d.tested ? tr("测试通过") : tr("待验证")} · <code>{d.head}</code></p>}
    {d.history && <details><summary>{tr("操作记录")}</summary>{d.history.map((h, i) => <p key={i}>{h}</p>)}</details>}
    {r.error && <p role="alert">{r.error}</p>}
    {waiting && <p>{merge ? tr("确认后将复核 CI、仓库审批及提交号，并立即尝试合入。") : tr("请核对上方技术方案和两轮评审。") + (d.repo ? tr("确认后将开发、测试，评审通过后自动推送并创建合并请求。") : tr("确认后将在隔离目录开发和测试。"))}</p>}
    {binding && <input className="studio-find" placeholder={tr("已有合并请求编号")} aria-label={tr("已有合并请求编号")} type="number" min={1} value={mr} onChange={e => bind(e.target.value)}/>}
    {canRevise &&
      <textarea className="studio-find" aria-label={tr("修改意见")} placeholder={tr("填写修改意见可退回重做")} value={feedback} onChange={e => write(e.target.value)} />}
    {active && <footer>
      {waiting && <button className="btn btn-primary" disabled={busy || !!feedback.trim()} onClick={() => {
        if (!merge || confirm(tr("确认将 {0} #{1} 的提交 {2} 合入 {3}？", d.repo, d.mr, d.tested, d.target))) act(merge ? "merge" : "design");
      }}>{merge ? tr("确认并自动合入") : tr("确认方案，开始开发")}</button>}
      {binding && <button className="btn btn-primary" disabled={busy || !Number(mr)} onClick={() => act("bind")}>{tr("关联并重新核验")}</button>}
      {failed && !binding && <button className="btn btn-primary" disabled={busy || !!feedback.trim()} onClick={() => act("retry")}>{d.pending === "merge" ? tr("只查询合入结果") : tr("重新验证")}</button>}
      {feedback.trim() && <button className="btn btn-ghost" disabled={busy} onClick={() => act("revise")}>{tr("退回修改")}</button>}
      <button className="btn btn-quiet" disabled={busy} onClick={() => confirm(tr("停止后续步骤？已推送的分支和已提交的合并请求会保留。")) && act("cancel")}>{tr("停止交付")}</button>
    </footer>}
  </article>;
}

export function DeliverySetup() {
  return <div className="delivery-setup">
    <p>{tr("在工作台电脑安装并登录飞书项目 CLI，再为本机 Codex 预设配置交付。")}</p>
    <pre><code>{"npm install -g @lark-project/meegle@1.0.30 --ignore-scripts\nmeegle auth login --host project.feishu.cn"}</code></pre>
    <p>{tr("在 config.yaml 的 deliveries 中指定空间、测试命令和 adapter: meegle，重启 Hub 后刷新。")}</p>
    <a href="https://github.com/yintamaa/moki-xiaoci/blob/main/docs/knowledge/meego-delivery.md" target="_blank" rel="noreferrer">{tr("查看配置示例与权限说明")}</a>
  </div>;
}

export function Deliveries({ peek }: { peek: (id: string) => void }) {
  const [data, set] = useState<Data>();
  const [agent, choose] = useState("");
  const [input, edit] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [focus, select] = useState(new URLSearchParams(location.hash.split("?")[1]).get("delivery"));
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const result = await req<Data>(path + (focus ? "?include=" + encodeURIComponent(focus) : ""), { headers: admin });
      if (n === seq.current) set(result);
    } catch (e) { fail((e as Error).message); }
  }, [focus]);
  useEffect(() => {
    reload();
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 4000);
    return () => clearInterval(timer);
  }, [reload]);
  const profile = data?.profiles?.find(p => p.agent === agent) || data?.profiles?.[0];
  async function post(body: object, id = "") {
    if (busy) return false;
    lock(true); fail("");
    try {
      const r = await postJSON<WorkflowRun>(path + (id ? "/" + id : ""), body, admin);
      select(r.id); if (!id) edit("");
      return true;
    } catch (e) { fail((e as Error).message); return false; }
    finally { await reload(); lock(false); }
  }
  const runs = [...(data?.runs || [])].sort((a,b) => Number(b.id === focus) - Number(a.id === focus));
  return <div className="studio-scroll"><div className="studio-grid delivery"><section>
    <form className="studio-card" onSubmit={e => {e.preventDefault();if (profile && input.trim()) post({ agent: profile.agent, input });}}>
      <h2>{tr("从飞书项目工作项开始")}</h2>
      {profile && <div className="studio-meta">
        <input required className="studio-find" aria-label={tr("飞书项目工作项")} placeholder={tr("粘贴工作项链接或输入空间标识/编号")} value={input} onChange={e => edit(e.target.value)} />
        <select aria-label={tr("交付仓库")} value={profile.agent} onChange={e => choose(e.target.value)}>{data?.profiles?.map(p => <option key={p.agent} value={p.agent}>{p.agent} · {p.repo || tr("本地验证")}</option>)}</select>
        <button className="btn btn-primary" disabled={busy || !input.trim()}>{tr("开始交付")}</button>
      </div>}
      {profile && <p>{profile.repo ? profile.project + " · " + profile.repo + " → " + profile.target : tr("本地验证模式 · 不推送、不建合并请求、不合入")} · <code>{profile.test.join(" ")}</code></p>}
      {profile?.meegle && <p>Meegle · {profile.project_slug || profile.project} {profile.repo && tr("· GitHub PR 将包含空间标识和工作项编号。")}</p>}
      {data && !profile && <DeliverySetup/>}
      {!data && !error && <p>{tr("加载中…")}</p>}
      {error && <p role="alert">{error}</p>}
    </form>
    {runs.map(r => <DeliveryRun key={r.id} r={r} busy={busy} post={post} peek={peek}/>)}
  </section><aside><div className="studio-card">
    <h2>{profile?.repo ? tr("两次确认") : tr("方案确认")}</h2>
    <p>{tr("核对方案、实现风险与验收用例。确认后，Codex 才能改动隔离副本。")}</p>
    {profile?.repo && <p><b>{tr("合入确认")}</b>　{tr("已配置发布仓库时，本地测试和代码评审通过后自动创建合并请求。CI 与仓库审批通过后，由你确认具体提交。")}</p>}
    <small>{tr("重复提交会打开已有流程，可在工作流记录中继续查看。")}</small>
  </div></aside></div></div>;
}
