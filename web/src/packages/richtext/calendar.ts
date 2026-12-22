import { tr } from "@life-agent/language/locale";
// LarkAgentX summaries and Feishu calendar v4 event records. No lookups or
// invitation actions. A partial/ambiguous record stays available as text.
export type Appointment = {
  label: string;
  title: string;
  when?: string;
  place?: string;
  href?: string;
  inactive?: boolean;
  attendees?: string[];
};

type Dict = Record<string, unknown>;
const object = (x: unknown): Dict => x && typeof x === "object" && !Array.isArray(x) ? x as Dict : {};
const str = (x: unknown) => typeof x === "string" ? x.trim() : "";

function summary(text: string): Appointment | undefined {
  if (text === "[GENERAL_CALENDAR类型消息]") return { label: "日程", title: tr("请在飞书中查看详情") };
  const [first, ...lines] = text.split(/\r?\n/);
  const found = /^\[(日程|日程已更新|日程卡片已失效|日程已取消|日程转让|日程回复|日历变更|预约通知)\](?!\()\s*(.+)$/.exec(first);
  if (!found || lines.length > 2 || lines.some(l => !l || l.startsWith("["))) return;
  const [, label, title] = found;
  const inactive = /取消|失效/.test(label);
  const when = /^\d{4}-\d\d-\d\d(?: |T)/.test(lines[0]) ? lines.shift() : "";
  if (lines.length > 1) return;
  return { label, title, inactive, when: inactive ? "" : when, place: inactive ? "" : lines[0] };
}

function validDate(text: string) {
  return /^\d{4}-\d\d-\d\d$/.test(text) && new Date(text).toISOString().slice(0, 10) === text;
}

function dateTime(value: unknown, zone: string) {
  const day = str(object(value).date);
  if (day) return validDate(day) ? day : "";
  const raw = object(value).timestamp ?? value;
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  const text = String(raw);
  if (/^\d{4}-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(text)) {
    new Intl.DateTimeFormat("en", { timeZone: zone }); // validate the supplied zone without shifting local clock times
    return validDate(text.slice(0, 10)) ? text.replace("T", " ") : "";
  }
  const epoch = /^(?:\d{10}|\d{13})$/.test(text);
  if (!epoch && (!/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(text) || !validDate(text.slice(0, 10)))) return "";
  const date = epoch ? new Date(Number(raw) * (text.length === 10 ? 1000 : 1)) : new Date(text);
  const fields = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (key: string) => fields.find(p => p.type === key)?.value;
  return part("year") + "-" + part("month") + "-" + part("day") + " " + part("hour") + ":" + part("minute");
}

function timeRange(event: Dict) {
  const from = event.start_time ?? event.startTime;
  const to = event.end_time ?? event.endTime;
  const startZone = str(object(from).timezone) || str(event.startTimezone) || str(event.timezone);
  const endZone = str(object(to).timezone) || str(event.endTimezone) || startZone;
  const start = dateTime(from, startZone || "UTC");
  const end = dateTime(to, endZone || "UTC");
  if (!start || (to != null && (!end || !!object(from).date !== !!object(to).date))) return "";
  if (object(from).date || event.isAllDay === true || event.is_all_day === true) {
    // Feishu all-day events end at the start of the next day.
    const first = start.slice(0, 10);
    const last = end && new Date(Date.parse(end.slice(0, 10)) - 86400000).toISOString().slice(0, 10);
    if (last && last < first) return "";
    return first + (last && last > first ? " " + tr("至") + " " + last : "") + " " + tr("全天");
  }
  const zone = startZone || (object(from).timestamp || /^\d+$|(?:Z|[+-]\d\d:\d\d)$/.test(String(from)) ? "UTC" : "");
  if (end && startZone !== endZone) return [start, zone, "–", end, endZone].filter(Boolean).join(" ");
  if (end && end < start) return "";
  const until = end && (end.slice(0, 10) === start.slice(0, 10) ? end.slice(11) : end);
  return start + (until ? "–" + until : "") + (zone ? " " + zone : "");
}

function eventRecord(value: unknown): Appointment | undefined {
  const item = object(value);
  const rsvp = object(item.rsvpCardInfo);
  const event = object(rsvp.basicEventInfo ?? item.eventCard ?? item);
  const title = str(event.summary) || str(event.title);
  if (!title || (!event.start_time && !event.startTime && !event.event_id)) return;
  // Don't turn an ordinary job log with a title and a start time into a meeting.
  if (!event.summary && !event.event_id && !event.calendar_id && !object(event.start_time).date &&
      !object(event.start_time).timestamp) return;
  const status = (str(rsvp.cardStatus) || str(event.status)).toLowerCase();
  const inactive = /^(cancelled|canceled|invalid|deleted)$/.test(status);
  const when = inactive ? "" : timeRange(event);
  if (!inactive && !when) return;
  const location = object(event.location);
  const rooms = Array.isArray(event.meetingRooms) ? event.meetingRooms.map(str) : [];
  const place = [...new Set([str(event.location), str(location.name), str(location.address), ...rooms].filter(Boolean))].join(" · ");
  return {
    label: inactive ? (status === "invalid" ? "日程卡片已失效" : "日程已取消") :
      status === "updated" ? "日程已更新" : "日程",
    inactive, title, when, place: inactive ? "" : place, href: inactive ? "" : str(event.app_link),
  };
}

export function appointments(source: string): Appointment[] | undefined {
  const text = source.trim();
  if (!text || text.length > 200000 || !/^[{[]/.test(text)) return;
  if (/^\[(?:日程|日历变更|预约通知|GENERAL_CALENDAR)/.test(text)) {
    const blocks = text.split(/\r?\n(?=\[)/);
    if (blocks.length > 100) return;
    const briefs = blocks.map(block => summary(block.trim()));
    if (briefs.every((item): item is Appointment => !!item)) return briefs;
    return;
  }
  if (!/"(?:start_time|startTime|event_id)"\s*:/.test(text)) return;
  try {
    const parsed: unknown = JSON.parse(text);
    const payload = object(parsed).data ?? parsed;
    const data = object(payload);
    const entries = data.items ?? data.events ?? data.event ?? payload;
    const rows = Array.isArray(entries) ? entries : [entries];
    if (!rows.length || rows.length > 100) return;
    const result: Appointment[] = [];
    for (const row of rows) {
      const item = eventRecord(row);
      if (!item) return;
      result.push(item);
    }
    return result;
  } catch { return; } // A broken timestamp, unknown zone or unfinished JSON remains readable.
}
