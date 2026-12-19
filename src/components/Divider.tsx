import { useState, type KeyboardEvent, type PointerEvent } from "react";

/** The panel's share of the space it splits with the results, in percent. */
export const DEFAULT_WIDTH = 46;
const MIN_PANEL = 340;
/** Includes the gap that holds the divider. */
const MIN_RESULTS = 350;
const GAP = 10;
const STEP = 3;

export function savedWidth(): number {
  const saved = Number(localStorage.getItem("detailWidth"));
  return saved > 0 && saved < 100 ? saved : DEFAULT_WIDTH;
}

/** Keeps both sides usable, whatever the window's size. */
export function clampWidth(percent: number, total: number): number {
  const most = ((total - MIN_RESULTS) / total) * 100;
  return Math.max(Math.min((MIN_PANEL / total) * 100, most), Math.min(percent, most));
}

export function Divider({ width, onChange }: { width: number; onChange: (percent: number) => void }) {
  const [dragging, setDragging] = useState(false);
  const save = (percent: number) => {
    onChange(percent);
    localStorage.setItem("detailWidth", String(percent));
  };
  const area = (target: Element) => target.parentElement!.getBoundingClientRect();

  const drag = (e: PointerEvent) => {
    if (!dragging) return;
    const { right, width: total } = area(e.currentTarget);
    save(clampWidth(((right - e.clientX - GAP / 2) / total) * 100, total));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? STEP : e.key === "ArrowRight" ? -STEP : 0;
    if (!by) return;
    e.preventDefault();
    const { width: total } = area(e.currentTarget);
    save(clampWidth(clampWidth(width, total) + by, total));
  };

  return (
    <div
      className={dragging ? "divider dragging" : "divider"} role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label="Width of the error details" aria-valuenow={Math.round(width)} aria-valuemin={0} aria-valuemax={100}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); } }}
      onPointerMove={drag} onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={() => save(DEFAULT_WIDTH)} onKeyDown={onKeyDown}
    />
  );
}
