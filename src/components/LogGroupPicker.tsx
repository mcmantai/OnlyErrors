import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { errorText, MAX_LOG_GROUPS, plural } from "../lib";
import { loadLogGroups } from "../logGroups";
import type { LogGroups } from "../types";

interface Props {
  profile: string;
  region: string;
  selected: string[];
  onChange: (groups: string[]) => void;
  /** Called with the full list, never one narrowed by the filter. */
  onLoaded?: (found: LogGroups) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}

export function LogGroupPicker({ profile, region, selected, onChange, onLoaded, open, setOpen }: Props) {
  const [filter, setFilter] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  // AWS only does the searching when there are too many groups to list at once.
  const serverFilter = truncated ? filter.trim() : "";

  useEffect(() => {
    setFilter("");
    setNames([]);
    setTruncated(false);
  }, [profile, region]);

  useEffect(() => {
    if (!profile || !region) return;
    let current = true;
    setLoading(true);
    setError(null);
    const timer = setTimeout(async () => {
      try {
        const found = await loadLogGroups(profile, region, serverFilter || undefined);
        if (!current) return;
        setNames(found.names);
        if (!serverFilter) onLoaded?.(found);
        // Stay in server search until the filter is cleared.
        setTruncated(found.truncated || serverFilter !== "");
      } catch (e) {
        if (current) setError(errorText(e));
      } finally {
        if (current) setLoading(false);
      }
    }, serverFilter ? 300 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [profile, region, serverFilter, attempt]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, setOpen]);

  const matches = names.filter((n) => n.toLowerCase().includes(filter.trim().toLowerCase()));
  const shown = [...selected, ...matches.filter((n) => !selected.includes(n))].slice(0, 500);
  const toggle = (name: string) =>
    onChange(selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name]);
  const label = selected.length === 0 ? "Select log groups" : selected.length === 1 ? selected[0] : plural(selected.length, "log group");

  return (
    <div className="picker" ref={root} onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
      <button type="button" ref={trigger} aria-label={`Log groups: ${label}`} className="segment" id="log-groups" aria-expanded={open} onClick={() => setOpen(!open)} title={selected.join("\n")}>
        <Icon name="logs" /><span className={selected.length ? "value" : "value muted"}>{label}</span><Icon name="chevron" />
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Log groups">
          <input autoFocus type="search" placeholder="Filter log groups" aria-label="Filter log groups" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
          {error ? (
            <div className="notice bad"><p>{error}</p><button type="button" className="quiet" onClick={() => setAttempt(attempt + 1)}>Try again</button></div>
          ) : (
            <ul>
              {shown.map((name) => {
                const checked = selected.includes(name);
                return (
                  <li key={name}>
                    <label>
                      <input type="checkbox" checked={checked} disabled={!checked && selected.length >= MAX_LOG_GROUPS} onChange={() => toggle(name)} />
                      <span className="mono">{name}</span>
                    </label>
                  </li>
                );
              })}
              {shown.length === 0 && <li className="muted empty-row">{loading ? "Loading log groups…" : filter ? "No log groups match." : `No log groups in ${region}.`}</li>}
            </ul>
          )}
          <footer>
            <span className="muted">
              {selected.length >= MAX_LOG_GROUPS ? `You can search up to ${MAX_LOG_GROUPS} at once.`
                : truncated ? "Type to search all log groups. Case matters."
                : `${selected.length} selected`}
            </span>
            {selected.length > 0 && <button type="button" className="quiet" onClick={() => onChange([])}>Clear</button>}
          </footer>
        </div>
      )}
    </div>
  );
}
