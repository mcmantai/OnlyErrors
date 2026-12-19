import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ago, formatTime, headline, type ErrorGroup } from "../lib";
import type { Severity } from "../types";
import { Icon } from "./Icon";

const ICONS = { error: "bug", timeout: "clock", fatal: "alert" } as const satisfies Record<Severity, string>;

/** Shortens the shared prefix first, so the distinguishing end stays readable. */
function Path({ name }: { name: string }) {
  const cut = name.lastIndexOf("/") + 1;
  return <span className="path"><span>{name.slice(0, cut)}</span><span>{name.slice(cut)}</span></span>;
}

interface Props {
  /** One row each. Without grouping, every row holds a single event. */
  rows: ErrorGroup[];
  grouped: boolean;
  /** More of the time range is left to search, so counts may still grow. */
  partial: boolean;
  selectedKey: string | null;
  onSelect: (row: ErrorGroup | null) => void;
  /** Moves to a newer (-1) or older (1) event within the selected row. */
  onStep: (by: -1 | 1) => void;
}

export function ErrorList({ rows, grouped, partial, selectedKey, onSelect, onStep }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const [now, setNow] = useState(Date.now);
  const chosen = rows.findIndex((r) => r.key === selectedKey);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedKey]);

  // Keeps "2 min" true while the window stays open.
  useEffect(() => setNow(Date.now()), [rows]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") return onSelect(null);
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      return onStep(e.key === "ArrowLeft" ? -1 : 1);
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = rows[Math.min(rows.length - 1, Math.max(0, chosen + step))];
    if (next && next.key !== selectedKey) onSelect(next);
  };

  return (
    <ul
      className={grouped ? "errors" : "errors every"} role="listbox" ref={list} tabIndex={0} onKeyDown={onKeyDown}
      aria-label="Errors. Use the up and down arrow keys to move between them." aria-activedescendant={chosen < 0 ? undefined : `${id}-${chosen}`}
    >
      {rows.map((row, i) => {
        const e = row.events[0];
        const message = headline(e);
        const count = row.events.length;
        return (
          <li key={row.key} id={`${id}-${i}`} role="option" aria-selected={i === chosen} className={e.severity} onClick={() => onSelect(i === chosen ? null : row)}>
            <span className="tile" role="img" aria-label={e.severity} title={e.severity}><Icon name={ICONS[e.severity]} /></span>
            <span className="what" title={e.summary}>
              <strong>{e.errorType ?? message}</strong>
              {e.errorType && message && <span className="message">{message}</span>}
            </span>
            <span className="where" title={grouped ? e.logGroup : `${e.logGroup}\n${e.logStream}`}>
              <Path name={e.logGroup} />
              {!grouped && <span className="stream">{e.logStream}</span>}
            </span>
            <time title={formatTime(e.timestampMs)}>{ago(e.timestampMs, now)}{!grouped && <small>{formatTime(e.timestampMs).slice(11, 19)}</small>}</time>
            {grouped && <span className={count > 1 ? "count many" : "count"} title={`Happened ${count.toLocaleString()}${partial ? " or more" : ""} ${count === 1 && !partial ? "time" : "times"}`}>{count.toLocaleString()}{partial && "+"}</span>}
          </li>
        );
      })}
    </ul>
  );
}
