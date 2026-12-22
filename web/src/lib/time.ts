import { tr, locale } from "@life-agent/language/locale";
export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 10) return tr("刚刚");
  if (s < 60) return tr("{0} 秒前", s);
  const m = Math.round(s / 60);
  if (m < 60) return tr("{0} 分钟前", m);
  const h = Math.round(m / 60);
  if (h < 24) return tr("{0} 小时前", h);
  const d = Math.round(h / 24);
  if (d < 7) return tr("{0} 天前", d);
  return new Date(t).toLocaleDateString(locale(), { month: "numeric", day: "numeric" });
}

/** Compact list timestamp: HH:mm today, 昨天, weekday within 7d, else M/D. */
export function listTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.floor((startOfToday - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  if (diffDays <= 0) return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
  if (diffDays === 1) return tr("昨天");
  if (diffDays < 7) return [tr("周日"), tr("周一"), tr("周二"), tr("周三"), tr("周四"), tr("周五"), tr("周六")][d.getDay()];
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.floor((startOfToday - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  if (diffDays <= 0) return tr("今天");
  if (diffDays === 1) return tr("昨天");
  return d.toLocaleDateString(locale(), { year: d.getFullYear() === now.getFullYear() ? undefined : "numeric", month: "long", day: "numeric", weekday: "short" });
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function sameDay(a: string, b: string): boolean {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
