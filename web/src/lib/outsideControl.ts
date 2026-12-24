import { tr } from "@life-agent/language/locale";
import type { OutsideSession } from "../types";

type Control = NonNullable<OutsideSession["control"]>;

// Older nodes only publish a channel. A capability list, including an empty
// one, always takes precedence over the compatibility defaults.
const legacy: Record<Control["channel"], string[]> = {
  "app-server": ["images", "skills", "stream", "queue"],
  peer: ["relay"],
  "agy-acp": ["images", "stream", "resume"],
  "agy-terminal": ["terminal"],
};

export function supports(control: Control | undefined, feature: string) {
  return !!control && (control.features ?? legacy[control.channel] ?? []).includes(feature);
}

// Older nodes omit the reason. A missing control object alone does not tell
// us whether the user disabled control, or whether this terminal was paired.
export function readOnlyHint(session: OutsideSession, lastChannel = ""): string | undefined {
  if (session.control || session.state === "stopped") return;
  if (session.control_reason === "disabled") return tr("这台电脑已关闭会话控制。请在原窗口继续。");
  if (session.runtime !== "agy") return;
  if (session.state === "needs") return tr("请先在原终端处理 agy 的确认请求。");
  switch (session.control_reason) {
    case "workspace": return tr("无法确定这条 agy 会话的工作目录，请在原窗口继续。");
    case "occupied": return tr("这条 agy 会话正由其他进程使用，请在原窗口继续。");
    case "unpaired": return tr("会话控制已开启，但这个 agy 终端未配对。当前只能查看。");
    default: return lastChannel === "agy-terminal"
      ? tr("与 agy 原终端的连接已断开。若刚发送过消息，请先在原终端核对，避免重复发送。")
      : tr("当前只读。小刺未连接到这个 agy 终端，请在原窗口继续。");
  }
}

// Copy only the ID for the original directory. Nothing here starts a second
// writer. An active terminal must release the session before it is resumed.
export function agyRecoveryCommand(session: OutsideSession): string | undefined {
  if (session.runtime !== "agy" || session.control || session.state === "stopped" || session.state === "needs" ||
      !session.cwd || (session.control_reason && session.control_reason !== "unpaired")) return;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session.session_id)) return;
  return `agy --conversation ${session.session_id}`;
}
