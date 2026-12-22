import { tr } from "@life-agent/language/locale";
import { useLayoutEffect, useRef, useState } from "react";

const STORAGE_KEY = "lifeagent.panelWidth";
const MIN = 360;

function readWidth() {
  try {
    const n = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(n) && n >= MIN) return n;
  } catch { /* storage is optional */ }
  return 560;
}

function maxWidth() {
  const sidebar = document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0;
  return Math.max(MIN, Math.min(960, window.innerWidth - sidebar - 480));
}

export function PanelResize() {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number }>();
  const [max, setMax] = useState(maxWidth);
  const [wanted, setWanted] = useState(readWidth);
  const width = Math.min(max, wanted);
  useLayoutEffect(() => {
    const resize = () => setMax(maxWidth());
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useLayoutEffect(() => {
    const panel = handle.current?.closest<HTMLElement>(".agent-panel");
    panel?.style.setProperty("--panel-width", width + "px");
    return () => { panel?.style.removeProperty("--panel-width"); };
  }, [width]);

  const update = (value: number, save: boolean) => {
    const next = Math.max(MIN, Math.min(max, Math.round(value)));
    setWanted(next);
    if (save) {
      try { localStorage.setItem(STORAGE_KEY, String(next)); } catch { /* tab only */ }
    }
  };
  return <div ref={handle} role="separator" aria-orientation="vertical" aria-label={tr("调整预览宽度")}
    aria-valuenow={width} aria-valuemin={MIN} aria-valuemax={max} tabIndex={0}
    title={tr("拖动调整宽度，双击恢复默认")}
    className="panel-resize"
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, width };
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (start && e.currentTarget.hasPointerCapture(e.pointerId)) update(start.width + start.x - e.clientX, false);
    }}
    onLostPointerCapture={() => {
      if (drag.current) update(width, true);
      drag.current = undefined;
    }}
    onDoubleClick={() => update(560, true)}
    onKeyDown={e => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      update(width + (e.key === "ArrowLeft" ? 24 : -24), true);
    }}
  />;
}
