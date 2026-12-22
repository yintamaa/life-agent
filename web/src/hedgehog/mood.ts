import { isEnglish, tr } from "@life-agent/language/locale";
import type { HedgehogMood } from "./sprites";

/** What the hub knows right now, reduced to what decides the hedgehog's mood. */
export interface HubPulse {
  approvals: number;      // agent operations waiting for you
  plans?: number;         // team plans waiting for your go
  notes?: number;         // 小刺's notes waiting for you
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
  if (p.approvals > 0 || plans > 0 || notes > 0) {
    const what = [p.approvals ? tr("{0} 个操作", p.approvals) : "", plans ? tr("{0} 个团队计划", plans) : "", notes ? tr("{0} 张便签", notes) : ""].filter(Boolean).join(isEnglish() ? ", " : "、");
    return { mood: "waiting", label: tr("小刺在等你拍板"), headline: tr("{0}等你拍板", what) + (p.needs ? tr("，还有 {0} 条消息要看", p.needs) : "") };
  }
  if (p.failed > 0 || p.sourceErrors.length > 0) {
    const parts = [p.failed ? tr("{0} 个任务失败了", p.failed) : "", p.sourceErrors.length ? tr("{0}连不上", p.sourceErrors.join(isEnglish() ? ", " : "、")) : ""].filter(Boolean);
    return { mood: "worried", label: tr("小刺有点慌"), headline: parts.join(isEnglish() ? ", " : "，") };
  }
  if (p.running > 0) {
    return { mood: "busy", label: tr("小刺在干活"), headline: tr("{0} 个任务在跑", p.running) + (asks ? tr("，{0} 条消息等你看", asks) : tr("，你先忙别的")) };
  }
  if (asks > 0) {
    return { mood: "thinking", label: tr("小刺在琢磨"), headline: tr("{0} 条消息等你看", asks) + (p.mentions ? tr("，其中 {0} 条 @了你", p.mentions) : "") };
  }
  if (hour >= 23 || hour < 6) return { mood: "sleepy", label: tr("小刺困了"), headline: tr("都处理完了，早点休息") };
  return { mood: "happy", label: tr("小刺很开心"), headline: tr("都处理完了，没有要你操心的事") };
}

export function greeting(hour = new Date().getHours()): string {
  if (hour < 6) return tr("夜深了");
  if (hour < 11) return tr("早上好");
  if (hour < 13) return tr("中午好");
  if (hour < 18) return tr("下午好");
  return tr("晚上好");
}
