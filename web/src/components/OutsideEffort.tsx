import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { reasoningSettings } from "./useSessionCatalog";
import { api, newOpKey } from "../api";
import { ChevronDown, Gauge, Layers } from "lucide-react";
import { ChoiceMenu, EffortMenu, effortName } from "../packages/model-picker";
import type { NativeView, OutsideSession } from "../types";

// The parent keys this component by the current connection and turn.
// An expired panel cannot apply a pending selection to a different turn.
export function OutsideEffort({ session, revision, disabled, onPending }: {
  session: OutsideSession; revision?: number; disabled: boolean; onPending: (value: boolean) => void;
}) {
  const { node, id, control, state, turn_at } = session;
  const { lease, channel, turn_id } = control!;
  const [info, setInfo] = useState<NativeView["reasoning"]>();
  const [scope, setScope] = useState("thread_effort");
  const [level, setLevel] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [refresh, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const posting = useRef(false);
  const action = useRef<AbortController>();
  const active = state === "working" && !!turn_id;
  const canSwitch = active && info?.turn_switching === true;
  const running = scope === "turn_effort";
  const applied = active && info?.applied_turn === turn_id && info?.applied_effort;
  useEffect(() => () => {
    action.current?.abort();
    if (posting.current) onPending(false);
  }, [onPending]);
  useEffect(() => {
    if (!lease) return;
    const abort = new AbortController();
    setLoading(true);
    api.outsideEffort(node, id, lease, abort.signal).then(v => {
      if (abort.signal.aborted) return;
      setInfo(v.reasoning); setLevel("");
      if (!v.reasoning?.turn_switching) setScope("thread_effort");
      if (!v.reasoning) setError(tr("请升级节点后重新连接。"));
    }).catch(e => {
      if (!abort.signal.aborted) { setInfo(undefined); setError(e.message || tr("思考等级读取失败")); }
    }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [node, id, lease, revision, refresh]);

  async function apply() {
    if (posting.current || disabled || loading || !info?.levels?.includes(level) || !lease || (running && !canSwitch)) return;
    const abort = action.current = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 20000);
    posting.current = true; onPending(true); setError(""); setReceipt("");
    try {
      await api.outsideControl(node, id, {
        action: scope, model: info.model, effort: level, previous_effort: info.thread,
        state, turn_at, channel, lease, turn_id,
      }, newOpKey(), abort.signal);
      setReceipt((running ? tr("本轮已应用") : tr("后续轮次已设为")) + " · " + effortName(level));
      setLevel("");
    } catch (e) {
      setError(abort.signal.aborted ? tr("未确认调整结果，请核对原窗口。") : (e as Error).message);
    } finally {
      clearTimeout(timeout); posting.current = false; onPending(false); reload(v => v + 1);
    }
  }
  return <details className="effort-panel">
    <summary className="model-trigger"><Gauge size={16} aria-hidden/>{tr("思考 ·")} {info ? effortName(info.thread) : loading ? tr("读取中…") : tr("重试")}{active && tr("（后续）")}{applied && " " + tr("· 本轮已设") + effortName(applied)}<ChevronDown className="model-chevron" size={13} aria-hidden/></summary>
    <div>
      {info && <small>{info.model || tr("原窗口未报告模型")} {tr("· 后续轮次")} {effortName(info.thread)}
        {applied && " " + tr("· 本轮上次已设为") + effortName(applied)}</small>}
      {info?.levels?.length ? <>
        {canSwitch && <ChoiceMenu label={tr("生效范围")} icon={<Layers size={15} aria-hidden/>} value={scope} disabled={disabled || loading}
          choices={[{ value: "thread_effort", label: tr("后续轮次") }, { value: "turn_effort", label: tr("仅本轮") }]}
          onChange={next => { setScope(next); setLevel(""); setReceipt(""); setError(""); }}/>}
        <EffortMenu pending levels={info.levels} value={level} disabled={disabled || loading}
          onChange={next => { setLevel(next); setReceipt(""); setError(""); }}/>
        <button type="button" className="btn btn-primary" disabled={disabled || loading || !level || (running ? !canSwitch : level === info.thread)} onClick={apply}>
          {posting.current ? tr("更新中…") : tr("应用")}
        </button>
        <small>{running ? tr("仅影响本轮接下来的步骤，不改变后续轮次。") :
          state === "working" && !turn_id ? tr("本轮还未同步，只能调整后续轮次。") :
          active && !canSwitch ? (info.turn_switching === false ? tr("原窗口未开启本轮调整，只能改后续轮次。") : tr("未确认本轮调整能力，只能改后续轮次。")) :
          tr("从下一轮开始生效，只改这个会话。")}</small>
      </> : !loading && info && <small>{tr("当前模型未提供可选等级，请在原窗口检查模型或升级 Codex。")}</small>}
      <small>{tr("原窗口单独设置，不受")}<a href={reasoningSettings}>{tr("工作台默认思考等级")}</a>{tr("影响。")}</small>
      {error && <small role="alert">{error}</small>}
      {receipt && <small role="status">{receipt}</small>}
      {(error || !info?.levels?.length || (active && !canSwitch)) && <button type="button" className="btn btn-ghost" disabled={disabled || loading}
        onClick={() => { setError(""); setReceipt(""); reload(v => v + 1); }}>{tr("重新读取")}</button>}
    </div>
  </details>;
}
