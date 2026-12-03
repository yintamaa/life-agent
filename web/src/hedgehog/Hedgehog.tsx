import { memo, useMemo } from "react";
import { PALETTE, SPRITES, type HedgehogMood } from "./sprites";

export type { HedgehogMood };

/** Merge each row's same-colored pixels into runs so a sprite is ~150 rects, not ~900. */
function runs(grid: readonly string[]) {
  const out: Array<{ x: number; y: number; w: number; c: string }> = [];
  grid.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      if (c === ".") { x++; continue; }
      let x2 = x;
      while (x2 < row.length && row[x2] === c) x2++;
      out.push({ x, y, w: x2 - x, c: PALETTE[c] ?? "#f0f" });
      x = x2;
    }
  });
  return out;
}

const CACHE = new Map<HedgehogMood, ReturnType<typeof runs>>();
const rectsFor = (mood: HedgehogMood) => {
  let r = CACHE.get(mood);
  if (!r) { r = runs(SPRITES[mood]); CACHE.set(mood, r); }
  return r;
};

/**
 * 小刺：life-agent 的吉祥物。一只像素刺猬，表情跟着全局状态走
 * （待命 / 开心 / 干活 / 等你拍板 / 想事情 / 困了 / 有点慌）。
 *
 * 动效只在 CSS 里（.hh 类），只动 transform，prefers-reduced-motion 下静止。
 * 像素图用 crispEdges 渲染，尺寸取 32 的整数倍时最清晰。
 */
export const Hedgehog = memo(function Hedgehog({ mood = "idle", size = 64, label, className = "", animate = true }: {
  mood?: HedgehogMood;
  size?: number;
  /** Accessible name; omit for decorative use. */
  label?: string;
  className?: string;
  animate?: boolean;
}) {
  const rects = useMemo(() => rectsFor(mood), [mood]);
  const w = SPRITES[mood][0].length;
  const h = SPRITES[mood].length;
  return (
    <svg
      className={`hh hh-${mood}${animate ? " hh-live" : ""} ${className}`}
      viewBox={`0 0 ${w} ${h}`}
      width={size}
      height={Math.round((size * h) / w)}
      shapeRendering="crispEdges"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <g className="hh-body">
        {rects.map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.w} height={1} fill={r.c} />)}
      </g>
    </svg>
  );
});
