import { useEffect, useRef, useState } from "react";
import { Mic, Square, Target } from "lucide-react";
import { api } from "../api";
import type { AssistantGoal, GoalMode, Note } from "../types";
import { Contribute } from "./Knowledge";

const labels = { focus: "持续推进", team: "团队复核", compare: "双方案比选" };
const hints = {
  focus: "持续推进到交付，连续两轮没有调度动作时暂停。",
  team: "按角色派活，每份交付都要独立只读复核。",
  compare: "分别执行并复核两个方案，比较证据后择优。会消耗更多调用。",
};

type SpeechSession = {
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
};

export function VoiceDraft({ append, error, onRecordingChange }: {
  append: (text: string) => void;
  error: (message: string) => void;
  onRecordingChange?: (recording: boolean) => void;
}) {
  const browser = window as Window & { SpeechRecognition?: new () => SpeechSession; webkitSpeechRecognition?: new () => SpeechSession };
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const current = useRef<SpeechSession>();
  const latest = useRef(append);
  latest.current = append;
  const notifyRecording = useRef(onRecordingChange);
  notifyRecording.current = onRecordingChange;
  const [recording, setRecording] = useState(false);
  const updateRecording = (next: boolean) => {
    setRecording(next);
    notifyRecording.current?.(next);
  };
  useEffect(() => () => {
    const session = current.current;
    current.current = undefined;
    session?.abort();
    notifyRecording.current?.(false);
  }, []);
  if (!Engine) return null;
  const toggle = () => {
    if (current.current) { current.current.stop(); return; }
    if (!confirm("浏览器可能把音频发给语音识别服务。仅转写到草稿，不自动发送。开始中文听写？")) return;
    const session = new Engine();
    session.lang = "zh-CN";
    current.current = session;
    session.onresult = event => {
      const phrase = event.results[0]?.[0]?.transcript.trim();
      if (current.current === session && phrase) latest.current(phrase);
    };
    session.onend = () => {
      if (current.current === session) { current.current = undefined; updateRecording(false); }
    };
    session.onerror = () => {
      if (current.current === session) error("听写失败，请检查麦克风权限或使用系统听写。");
      session.onend();
    };
    try { updateRecording(true); session.start(); } catch { session.onerror(); }
  };
  return <button className="btn btn-quiet btn-sm" type="button" onClick={toggle} aria-pressed={recording}>
    {recording ? <Square size={14}/> : <Mic size={14}/>}{recording ? "结束听写" : "听写"}
  </button>;
}

export function GoalPicker({ mode, choose, limit, setLimit, disabled, goalIssue, reviewIssue }: {
  goalIssue: string; reviewIssue: string;
  mode: GoalMode | ""; choose: (mode: GoalMode | "") => void; limit: number; setLimit: (limit: number) => void; disabled: boolean;
}) {
  const issue = (key: string) => goalIssue || (key !== "focus" ? reviewIssue : "");
  return <>
    <label><Target size={15}/>对话模式
      <select aria-label="对话模式" value={mode} disabled={disabled} onChange={event => choose(event.target.value as GoalMode | "")}>
        <option value="">普通对话</option>
        {Object.entries(labels).map(([key, label]) => <option key={key} value={key} disabled={!!issue(key)}>{label}{issue(key) && "（暂不可用）"}</option>)}
      </select>
    </label>
    {mode && <><select value={limit} aria-label="主会话轮次上限" disabled={disabled} onChange={event => setLimit(Number(event.target.value))}>
      {[6, 12, 24].map(value => <option key={value} value={value}>最多 {value} 轮</option>)}
    </select><small>{issue(mode) || hints[mode] + "轮次仅统计小刺的对话。"}</small></>}
  </>;
}

function exportLesson(goal: AssistantGoal) {
  const name = `goal-${goal.id.toLowerCase().replace(/[^a-z0-9-]/g, "")}`;
  const body = `---\nname: ${name}\ndescription: ${JSON.stringify("在类似任务中复用已验证的步骤：" + goal.target.slice(0, 90))}\n---\n\n# 适用场景\n\n${goal.target}\n\n# 工作步骤\n\n${goal.lesson}\n\n# 验收参考\n\n${goal.evidence}\n`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type: "text/markdown" }));
  link.download = "SKILL.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export function GoalPanel({ goal, notes, busy, refresh, error, peek }: {
  goal: AssistantGoal; notes: Note[]; busy: boolean; refresh?: () => void; error?: (message: string) => void; peek: (id: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const assigned = notes.filter(note => goal.notes?.includes(note.id));
  const winner = assigned.find(note => note.id === goal.winner);
  const control = async (command: "resume" | "pause" | "end") => {
    if (command === "end" && !confirm(goal.state === "candidate" ? "放弃本次候选？退出后不会记为正式交付。" : "退出持续目标？小刺会继续跟进未完成的任务。")) return;
    setPending(true);
    error?.("");
    try { await api.controlGoal(goal.id, command); refresh?.(); }
    catch (failure) { error?.((failure as Error).message); }
    finally { setPending(false); }
  };
  if (goal.state === "ended") return null;
  const candidate = goal.state === "candidate" || (goal.state === "done" && goal.target.startsWith("TASK-103 · PD RSI") && !goal.receipt);
  const done = goal.state === "done" || candidate;
  return <section className="goal-panel" aria-label="目标进度">
    <div className="goal-row">
      <strong>{labels[goal.mode]} · {candidate ? "待落地" : done ? "已交付" : goal.state === "paused" ? "暂停" : busy ? "推进中" : "跟进中"}</strong>
      <span>第 {goal.turns} / {goal.limit} 轮</span>
      {goal.state === "candidate" && refresh && <button className="btn btn-quiet btn-sm" disabled={pending || busy} onClick={() => control("end")}>放弃候选</button>}
      {!done && <>
        {goal.state === "paused" ? <button className="btn btn-ghost btn-sm" disabled={pending || busy} onClick={() => control("resume")}>
          {goal.turns >= goal.limit ? "再给 6 轮" : "继续"}
        </button> : <button className="btn btn-ghost btn-sm" disabled={pending} onClick={() => control("pause")}>暂停调度</button>}
        <button className="btn btn-quiet btn-sm" disabled={pending || busy} onClick={() => control("end")}>退出目标</button>
      </>}
    </div>
    <details><summary title={goal.target}>{candidate ? "候选复核 · " : done ? "交付证据与复盘 · " : ""}{goal.target}</summary>
      <p>{goal.target}</p>
      {assigned.map(note => <button className="btn btn-quiet btn-sm" key={note.id} onClick={() => peek(note.task_id)}>
        {winner === note ? "选中 · " : ""}{note.title} · {note.outcome === "accepted" ? "通过" : note.outcome ? "取消" : note.state === "review" ? "待验收" : note.state === "needs_user" ? "待决定" : "执行中"}
      </button>)}
      {done && <p>{goal.evidence}</p>}
      {done && !candidate && <><strong>可复用经验</strong><p>{goal.lesson}</p>
        <Contribute text={`${goal.target}\n\n${goal.lesson}\n\n${goal.evidence}`} source="小刺目标复盘"/>
        <button className="btn btn-quiet btn-sm" onClick={() => exportLesson(goal)}>下载 Skill 草稿</button>
      </>}
    </details>
    {goal.receipt && <p>{goal.receipt.version} · {goal.receipt.entry} · {goal.receipt.result} · {goal.receipt.recovery}</p>}
    {candidate && !goal.reason && <p>历史候选没有正式入口验收记录。</p>}
    {goal.reason && <div role="status">{goal.reason}</div>}
  </section>;
}
