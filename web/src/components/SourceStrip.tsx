import { tr } from "@life-agent/language/locale";
import { useEffect, useState } from "react";
import { PlatformMark, STATE_LABEL } from "../platform";
import { relTime } from "../lib/time";
import { StatusPill, type Health } from "./StatusPill";
import type { Source } from "../types";
import { waitingForPhone } from "../packages/inbox/receiver";
export { waitingForPhone };

export function sourceHealth(sources: Source[]): { health: Health; label: string } {
  if (!sources.length) return { health: "off", label: tr("未配置渠道") };
  const err = sources.filter((s) => s.state === "error" && !s.can_login).length;
  const login = sources.filter((s) => s.can_login).length;
  const pending = sources.filter((s) => (s.state === "connecting" || s.state === "syncing") && !waitingForPhone(s)).length;
  const live = sources.filter((s) => s.state !== "disabled").length;
  const waiting = sources.filter(waitingForPhone).length;
  if (live === 0) return { health: "off", label: tr("渠道都未启用") };
  if (err) return { health: "err", label: tr("{0} 个渠道 · {1} 异常", live, err) };
  if (login) return { health: "warn", label: login === 1 ? tr("待登录") : tr("{0} 个渠道待登录", login) };
  if (pending) return { health: "warn", label: tr("{0} 个渠道 · {1} 连接中", live, pending) };
  if (waiting && waiting === live) return { health: "off", label: tr("等待首次上报") };
  if (waiting) return { health: "ok", label: tr("{0} 个渠道正常 · {1} 待上报", live - waiting, waiting) };
  return { health: "ok", label: tr("{0} 个渠道正常", live) };
}

/** Channel health in the page header; picking a channel filters the list. */
export function SourceStrip({ sources, active, onPick }: { sources: Source[]; active?: string; onPick: (id?: string) => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const { health, label } = sourceHealth(sources);

  return (
    <StatusPill health={health} label={label}>
      {(close) => sources.length ? (
        <ul className="status-list" aria-label={tr("渠道状态")}>
          {sources.map((s) => {
            const isActive = active === s.id;
            return (
              <li key={s.id}>
                <button className={`status-item state-${s.can_login ? "connecting" : s.state}${isActive ? " is-active" : ""}`} aria-pressed={isActive}
                  onClick={() => { onPick(isActive ? undefined : s.id); close(); }}>
                  <PlatformMark platform={s.platform} size={16} />
                  <span className="status-item-main">
                    <span className="status-item-name">{s.name}</span>
                    <span className="status-item-sub">
                      {s.state === "error" && s.error ? s.error
                        : waitingForPhone(s) ? tr("等待手机首次上报此来源的消息")
                        : `${STATE_LABEL[s.state]}${s.state !== "disabled" ? ` · ${s.state === "error" ? tr("上次") : tr("同步")} ${relTime(s.last_sync_at)}` : ""} · ${s.can_send ? tr("发送已启用") : tr("只读")}`}
                    </span>
                  </span>
                  <span className="source-dot" aria-label={s.can_login ? tr("待登录") : STATE_LABEL[s.state]} />
                </button>
              </li>
            );
          })}
          <li className="status-foot">{tr("选择渠道，只看该渠道的聊天")}</li>
        </ul>
      ) : <div className="status-empty">{tr("还没有配置任何渠道（config.yaml）")}</div>}
    </StatusPill>
  );
}
