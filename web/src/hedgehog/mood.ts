import type { HedgehogMood } from "./sprites";

/** What the hub knows right now, reduced to what decides the hedgehog's mood. */
export interface HubPulse {
  approvals: number;      // agent operations waiting for you
  plans?: number;         // team plans waiting for your go
  notes?: number;         // 小刺's notes waiting for you
  outsideNeeds?: number;  // outside sessions waiting for your confirmation
  failed: number;         // tasks that failed and were not looked at
  running: number;        // tasks working right now
  needs: number;          // conversations in 需要看
  mentions: number;
  sourceErrors: string[]; // names of sources in error
  hour?: number;          // local hour, for the night mood
}

export interface MoodRead {
  mood: HedgehogMood;
  /** One sentence for the headline. */
  headline: string;
  /** Plain-language label of the mood, for the hedgehog's accessible name. */
  label: string;
}

/**
 * Priority follows "what needs you first": a decision only you can make,
 * then something broken, then work in progress, then messages, then rest.
 */
export function readMood(p: HubPulse): MoodRead {
  const hour = p.hour ?? new Date().getHours();
  const asks = p.approvals + p.needs;
  const plans = p.plans ?? 0;
  const notes = p.notes ?? 0;
  const outsideNeeds = p.outsideNeeds ?? 0;
  if (p.approvals > 0 || plans > 0 || notes > 0 || outsideNeeds > 0) {
    const what = [
      p.approvals ? `${p.approvals} 个操作` : "",
      outsideNeeds ? `${outsideNeeds} 个原会话` : "",
      plans ? `${plans} 个团队计划` : "",
      notes ? `${notes} 张便签` : "",
    ].filter(Boolean).join("、");
    return { mood: "waiting", label: "小刺在等你拍板", headline: `${what}等你拍板` + (p.needs ? `，还有 ${p.needs} 条消息要看` : "") };
  }
  if (p.failed > 0 || p.sourceErrors.length > 0) {
    const parts = [p.failed ? `${p.failed} 个任务失败了` : "", p.sourceErrors.length ? `${p.sourceErrors.join("、")}连不上` : ""].filter(Boolean);
    return { mood: "worried", label: "小刺有点慌", headline: parts.join("，") };
  }
  if (p.running > 0) {
    return { mood: "busy", label: "小刺在干活", headline: `${p.running} 个任务在跑` + (asks ? `，${asks} 条消息等你看` : "，你先忙别的") };
  }
  if (asks > 0) {
    return { mood: "thinking", label: "小刺在琢磨", headline: `${asks} 条消息等你看` + (p.mentions ? `，其中 ${p.mentions} 条 @了你` : "") };
  }
  if (hour >= 23 || hour < 6) return { mood: "sleepy", label: "小刺困了", headline: "都处理完了，早点休息" };
  return { mood: "happy", label: "小刺很开心", headline: "都处理完了，没有要你操心的事" };
}

export function greeting(hour = new Date().getHours()): string {
  if (hour < 6) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 13) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}
