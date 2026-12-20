import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ago, foundIn, formatTime, headline, type ErrorGroup, type Sort, type SortKey } from "../lib";
import type { Severity } from "../types";
import { Icon } from "./Icon";

const ICONS = { error: "bug", timeout: "clock", fatal: "alert" } as const satisfies Record<Severity, string>;

/** Shortens the shared prefix first, so the distinguishing end stays readable. */
function Path({ name }: { name: string }) {
  const cut = name.lastIndexOf("/") + 1;
  return <span className="path"><span>{name.slice(0, cut)}</span><span>{name.slice(cut)}</span></span>;
}

/** Doubles as the sort control. Times and counts start from the largest, names from A. */
export function ListHeader({ grouped, sort, onSort }: { grouped: boolean; sort: Sort; onSort: (sort: Sort) => void }) {
  const column = (key: SortKey, label: string, className: string) => {
    const on = sort.key === key;
    const largestFirst = key === "timestampMs" || key === "count";
    return (
      <button
        className={`${className}${on ? " on" : ""}`} title={`Sort by ${label.toLowerCase()}`}
        aria-label={on ? `${label}, sorted ${sort.descending ? "descending" : "ascending"}` : label}
        onClick={() => onSort({ key, descending: on ? !sort.descending : largestFirst })}
      >
        {label}{on && <span className={sort.descending ? "arrow" : "arrow up"}><Icon name="chevron" /></span>}
      </button>
    );
  };
  return (
    <div className={grouped ? "columns" : "columns every"} role="group" aria-label="Sort by">
      {column("summary", "Error", "what")}
      {column("logGroup", "Log Group", "where")}
      {column("timestampMs", grouped ? "Last Seen" : "Time", "when")}
      {grouped && column("count", "Count", "count")}
    </div>
  );
}

/** Fills the list until the first errors arrive. */
export function Placeholders({ grouped }: { grouped: boolean }) {
  return (
    <ul className={grouped ? "errors loading" : "errors every loading"} aria-hidden="true">
      {[62, 44, 71, 53, 66, 38, 58].map((width) => (
        <li key={width}>
          <span className="tile" /><span className="what"><i style={{ width: `${width / 2}%` }} /><i style={{ width: `${width}%` }} /></span>
          <span className="where"><i /></span><span className="when"><i /></span>{grouped && <span className="count"><i /></span>}
        </li>
      ))}
    </ul>
  );
}

interface Props {
  /** One row each. Without grouping, every row holds a single event. */
  rows: ErrorGroup[];
  /** What the rows were made from. A new one means more errors were found. */
  source: unknown;
  grouped: boolean;
  /** More of the time range is left to search, so counts may still grow. */
  partial: boolean;
  /** The search covers more than one day, so a time alone isn't enough. */
  showDate: boolean;
  /** The search text, to say where it was found when a row doesn't show it. */
  needle: string;
  selectedKey: string | null;
  onSelect: (row: ErrorGroup | null) => void;
  /** Moves to a newer (-1) or older (1) event within the selected row. */
  onStep: (by: -1 | 1) => void;
}

export function ErrorList({ rows, source, grouped, partial, showDate, needle, selectedKey, onSelect, onStep }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const [now, setNow] = useState(Date.now);
  const chosen = rows.findIndex((r) => r.key === selectedKey);

  // Only errors that were just found slide in, not ones a filter or sort brings back.
  const seen = useRef(new Set<string>());
  const last = useRef<unknown>(null);
  useLayoutEffect(() => {
    const found = last.current !== source && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    last.current = source;
    let moved = 0;
    rows.forEach(({ key }, i) => {
      if (seen.current.has(key)) return;
      seen.current.add(key);
      if (found && moved < 12) {
        list.current!.children[i].animate(
          [{ opacity: 0, transform: "translateY(-10px)", background: "var(--wash)" }, {}],
          { duration: 350, delay: 45 * moved++, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "backwards" },
        );
      }
    });
  }, [rows, source]);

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
    if (e.key === "Escape") {
      list.current?.focus();
      return onSelect(null);
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      return onStep(e.key === "ArrowLeft" ? -1 : 1);
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    list.current?.focus();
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
        const place = foundIn(e, needle);
        return (
          <li key={row.key} id={`${id}-${i}`} role="option" aria-selected={i === chosen} className={e.severity} onClick={() => onSelect(i === chosen ? null : row)}>
            <span className="tile" role="img" aria-label={e.severity} title={e.severity}><Icon name={ICONS[e.severity]} /></span>
            <span className="what" title={`${e.summary}\n${e.logGroup}`}>
              <strong>{e.errorType ?? message}</strong>
              {((e.errorType && message) || place) && (
                <span className="line">
                  {e.errorType && message && <span className="message">{message}</span>}
                  {place && <small className="found">Found in {place}</small>}
                </span>
              )}
            </span>
            <span className="where" title={e.logGroup}><Path name={e.logGroup} /></span>
            <time className="when" title={formatTime(e.timestampMs)}>{grouped ? ago(e.timestampMs, now) : formatTime(e.timestampMs).slice(showDate ? 5 : 11, 19)}</time>
            {grouped && <span className={count > 1 ? "count many" : "count"} title={`Happened ${count.toLocaleString()}${partial ? " or more" : ""} ${count === 1 && !partial ? "time" : "times"}`}>{count.toLocaleString()}{partial && "+"}</span>}
          </li>
        );
      })}
    </ul>
  );
}
