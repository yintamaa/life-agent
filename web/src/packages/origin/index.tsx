import "./origin.css";

export type Origin = "manual" | "automatic";

export function byOrigin<T extends { automatic?: boolean }>(rows: T[], origin: Origin) {
  return rows.filter(row => !!row.automatic === (origin === "automatic"));
}

export function OriginSwitch({ label, value, onChange }: {
  label: string; value: Origin; onChange: (next: Origin) => void;
}) {
  return <div className="origin-switch" role="group" aria-label={label}>
    {(["manual", "automatic"] as const).map(key =>
      <button type="button" key={key} aria-pressed={key === value}
        onClick={() => { if (key !== value) onChange(key); }}>
        {key === "manual" ? "手动" : "自动化"}
      </button>)}
  </div>;
}
