import { tr } from "@life-agent/language/locale";
import { Bell, BellOff, BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, pushApi } from "../api";
import { disablePush, enablePush, isIOSApp, pushState, type PushState } from "../lib/push";

/** Compact per-device notification switch for the 待办 header. */
export function PushControl({ showUnsupported = false }: { showUnsupported?: boolean } = {}) {
  const [st, setSt] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    pushState().then(setSt).catch(() => setSt("unsupported"));
  }, []);

  const run = async (fn: () => Promise<PushState | void>, ok?: string) => {
    setBusy(true); setNote("");
    try {
      const next = await fn();
      if (next) setSt(next);
      if (ok) setNote(ok);
    } catch (e) {
      if (e instanceof ApiError && e.status === 503) setSt("off-server");
      else setNote((e as Error).message);
    } finally { setBusy(false); }
  };

  if (st === null) return null;
  if (st === "unsupported") return showUnsupported ? <div className="push-ctl"><span className="push-hint"><BellOff size={13} /> {tr("这个浏览器收不到推送")}</span></div> : null;
  return (
    <div className="push-ctl">
      {st === "app" && isIOSApp() ? (
        <span className="push-hint"><BellRing size={13} /> {tr("App 打开时可接收提醒。需要后台推送时，可在 Safari 将工作台添加到主屏幕并开启通知。")}</span>
      ) : st === "app" ? (
        <>
          <span className="push-on"><BellRing size={13} /> {tr("通知由 App 推送")}</span>
          <button className="btn btn-ghost btn-sm" disabled={busy}
            onClick={() => run(async () => { const r = await pushApi.test(); setNote(r.stream ? tr("已发出（{0} 台设备在线）", r.stream) : tr("没有设备连着 hub")); })}>{tr("测试")}</button>
        </>
      ) : st === "on" ? (
        <>
          <span className="push-on"><BellRing size={13} /> {tr("通知已开启")}</span>
          <button className="btn btn-ghost btn-sm" disabled={busy}
            onClick={() => run(async () => { const r = await pushApi.test(); setNote((r.web_push ?? r.delivered) ? tr("已发送测试通知") : tr("没有送达任何浏览器")); })}>{tr("测试")}</button>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => run(disablePush)}>{tr("关闭")}</button>
        </>
      ) : st === "default" ? (
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => run(enablePush, tr("审批和任务完成会通知这台设备"))}>
          <Bell size={13} /> {tr("开启通知")}
        </button>
      ) : st === "denied" ? (
        <span className="push-hint"><BellOff size={13} /> {tr("通知被拒绝：在浏览器的网站设置里允许通知后刷新")}</span>
      ) : st === "needs-install" ? (
        <span className="push-hint"><Bell size={13} /> {tr("在 Safari 点「分享 → 添加到主屏幕」，从主屏幕打开后才能开启通知")}</span>
      ) : (
        <span className="push-hint"><BellOff size={13} /> {tr("hub 未启用推送")}</span>
      )}
      {note && <span className="push-note">{note}</span>}
    </div>
  );
}
