import "./origin.css";

export type Origin = "manual" | "automatic";

export const originLabels = { manual: "人工触发", automatic: "平台派生", all: "全部" };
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
      <button type="button" key={key} aria-pressed={key === value}
        onClick={() => { if (key !== value) onChange(key); }}>
        {originLabels[key]}
      </button>)}
  </div>;
}
