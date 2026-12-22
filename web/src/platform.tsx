import { tr } from "@life-agent/language/locale";
import type { Platform, SourceState } from "./types";

export const PLATFORM: Record<Platform, { label: string; color: string; glyph: string }> = {
  extension: { get label() { return tr("扩展"); }, color: "#406B78", get glyph() { return tr("扩"); } },
  wechat: { get label() { return tr("微信"); }, color: "#07C160", get glyph() { return tr("微"); } },
  feishu: { get label() { return tr("飞书"); }, color: "#3370FF", get glyph() { return tr("飞"); } },
  qq: { label: "QQ", color: "#12B7F5", glyph: "Q" },
  discord: { label: "Discord", color: "#5865F2", glyph: "D" },
  wecom: { get label() { return tr("企业微信"); }, color: "#1976d2", get glyph() { return tr("企"); } },
  dingtalk: { get label() { return tr("钉钉"); }, color: "#1677ff", get glyph() { return tr("钉"); } },
  telegram: { label: "Telegram", color: "#168ACD", glyph: "T" },
  slack: { label: "Slack", color: "#611F69", glyph: "S" },
  imessage: { label: "iMessage", color: "#2581EA", glyph: "i" },
  mail: { get label() { return tr("邮件"); }, color: "#E8890C", glyph: "@" },
  sms: { get label() { return tr("短信"); }, color: "#34A853", get glyph() { return tr("信"); } },
  notification: { get label() { return tr("手机通知"); }, color: "#6B7280", get glyph() { return tr("通"); } },
};

export const STATE_LABEL: Record<SourceState, string> = {
  get ok() { return tr("正常"); },
  get syncing() { return tr("同步中"); },
  get connecting() { return tr("连接中"); },
  get error() { return tr("异常"); },
  get disabled() { return tr("未启用"); },
};

export function PlatformMark({ platform, size = 16 }: { platform: Platform; size?: number }) {
  const p = PLATFORM[platform] ?? PLATFORM.mail;
  return (
    <span
      className="pmark"
      style={{ background: p.color, width: size, height: size, fontSize: Math.round(size * 0.62) }}
      aria-label={p.label}
      title={p.label}
    >
      {p.glyph}
    </span>
  );
}

const AVATAR_TINTS = ["#E9DCF3", "#F6E1D3", "#D8E6F7", "#F3D9E2", "#EFE3C2", "#D9EADF", "#E6E0D6"];

export function tintFor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return AVATAR_TINTS[Math.abs(h) % AVATAR_TINTS.length];
}
