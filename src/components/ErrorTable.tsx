import { useEffect, useRef, type KeyboardEvent } from "react";
import { formatTime, shortDay, type ErrorGroup, type Sort, type SortKey } from "../lib";
import { Icon } from "./Icon";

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
  sort: Sort;
  onSort: (sort: Sort) => void;
}

export function ErrorTable({ rows, grouped, partial, selectedKey, onSelect, onStep, sort, onSort }: Props) {
  const body = useRef<HTMLTableSectionElement>(null);
  const columns: { key: SortKey; label: string }[] = [
    { key: "timestampMs", label: grouped ? "Last seen" : "Timestamp" },
    { key: "severity", label: "Severity" },
    { key: "summary", label: "Message" },
    ...(grouped ? [{ key: "count" as const, label: "Count" }] : []),
    { key: "logGroup", label: "Log Group" },
    ...(grouped ? [] : [{ key: "logStream" as const, label: "Log Stream" }]),
  ];

  useEffect(() => {
    body.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedKey]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") return onSelect(null);
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      return onStep(e.key === "ArrowLeft" ? -1 : 1);
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const index = rows.findIndex((r) => r.key === selectedKey);
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + step))];
    if (next && next.key !== selectedKey) onSelect(next);
  };

  return (
    <table className="errors">
      <thead>
        <tr>
          {columns.map(({ key, label }) => {
            const active = sort.key === key;
            return (
              <th key={key} className={`col-${key}`} aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}>
                <button onClick={() => onSort({ key, descending: active ? !sort.descending : ["timestampMs", "severity", "count"].includes(key) })}>
                  {label}{active && <Icon name="chevron" />}
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody ref={body} tabIndex={0} aria-label="Errors. Use the up and down arrow keys to move between them." onKeyDown={onKeyDown}>
        {rows.map((row) => {
          const e = row.events[0];
          const selected = row.key === selectedKey;
          return (
            <tr key={row.key} aria-selected={selected} onClick={() => onSelect(selected ? null : row)}>
              <td className="col-timestampMs" title={formatTime(e.timestampMs)}><span className="day">{shortDay(e.timestampMs)}</span>{formatTime(e.timestampMs).slice(11, 19)}</td>
              <td className="col-severity"><span className={`severity ${e.severity}`}>{e.severity}</span></td>
              <td className="col-summary" title={e.summary}>{e.summary}</td>
              {grouped && <td className={row.events.length > 1 ? "col-count many" : "col-count"}>{row.events.length.toLocaleString()}{partial && "+"}</td>}
              <td className="col-logGroup" title={e.logGroup}><Path name={e.logGroup} /></td>
              {!grouped && <td className="col-logStream" title={e.logStream}>{e.logStream}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
