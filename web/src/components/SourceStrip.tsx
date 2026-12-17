import { useEffect, useState } from "react";
import { PlatformMark, STATE_LABEL } from "../platform";
import { relTime } from "../lib/time";
import { StatusPill, type Health } from "./StatusPill";
import type { Source } from "../types";

/** Phone-fed sources (Android app) sit in "connecting" until a phone reports; that is waiting, not trouble. */
export const waitingForPhone = (s: Source) =>
  (s.platform === "sms" || s.platform === "notification") && s.state === "connecting" && !s.last_sync_at;

export function sourceHealth(sources: Source[]): { health: Health; label: string } {
  if (!sources.length) return { health: "off", label: "未配置渠道" };
  const err = sources.filter((s) => s.state === "error" && !s.can_login).length;
  const login = sources.filter((s) => s.can_login).length;
  const pending = sources.filter((s) => (s.state === "connecting" || s.state === "syncing") && !waitingForPhone(s)).length;
  const live = sources.filter((s) => s.state !== "disabled").length;
  const waiting = sources.filter(waitingForPhone).length;
  if (live === 0) return { health: "off", label: "渠道都未启用" };
  if (err) return { health: "err", label: `${live} 个渠道 · ${err} 异常` };
  if (login) return { health: "warn", label: login === 1 ? "待登录" : `${login} 个渠道待登录` };
  if (pending) return { health: "warn", label: `${live} 个渠道 · ${pending} 连接中` };
  if (waiting && waiting === live) return { health: "off", label: "等手机连上" };
  if (waiting) return { health: "ok", label: `${live - waiting} 个渠道正常 · ${waiting} 等手机` };
  return { health: "ok", label: `${live} 个渠道正常` };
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
        <ul className="status-list" aria-label="渠道状态">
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
                        : waitingForPhone(s) ? "等手机上的 App 连上 hub"
                        : `${STATE_LABEL[s.state]}${s.state !== "disabled" ? ` · ${s.state === "error" ? "上次" : "同步"} ${relTime(s.last_sync_at)}` : ""} · ${s.can_send ? "发送已启用" : "只读"}`}
                    </span>
                  </span>
                  <span className="source-dot" aria-label={s.can_login ? "待登录" : STATE_LABEL[s.state]} />
                </button>
              </li>
            );
          })}
          <li className="status-foot">点一个渠道只看它的会话</li>
        </ul>
      ) : <div className="status-empty">还没有配置任何渠道（config.yaml）</div>}
    </StatusPill>
  );
}
