import "./origin.css";

export type Origin = "manual" | "automatic";

export const originLabels = { manual: "手动发起", automatic: "自动发起", all: "全部" };
const descriptions = {
  manual: "手动新建、从本机接入或未标明来源的会话",
  automatic: "由定时任务、巡检或消息规则发起的会话",
  all: "同时查看手动和自动发起的会话",
};
export type OriginFilter = keyof typeof originLabels;

export function byOrigin<T extends { automatic?: boolean }>(rows: T[], origin: OriginFilter) {
  if (origin === "all") return rows;
  return rows.filter(row => !!row.automatic === (origin === "automatic"));
}

export function OriginSwitch({ label, value, onChange }: {
  label: string; value: OriginFilter; onChange: (next: OriginFilter) => void;
}) {
  return <div className="origin-switch" role="group" aria-label={label}>
    {(["manual", "automatic", "all"] as const).map(key =>
      <button type="button" key={key} title={descriptions[key]} aria-pressed={key === value}
        onClick={() => { if (key !== value) onChange(key); }}>
        {originLabels[key]}
      </button>)}
  </div>;
}
