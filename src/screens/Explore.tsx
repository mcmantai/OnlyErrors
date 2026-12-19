import { useEffect, useMemo, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { api } from "../api";
import type { Draft, Results } from "../App";
import { Icon } from "../components/Icon";
import { Detail } from "../components/Detail";
import { Divider, savedWidth } from "../components/Divider";
import { ErrorList } from "../components/ErrorList";
import { LogGroupPicker } from "../components/LogGroupPicker";
import { Menu } from "../components/Menu";
import { CustomRange, RangePicker } from "../components/RangePicker";
import { describeRange, errorText, groupEvents, keys, plural, SORTS, sortEvents, toCsv, type Sort } from "../lib";
import type { Profile, Rule, SavedQuery, Severity } from "../types";

const ROWS = 200;

const SEVERITIES: { value: Severity | ""; label: string }[] = [
  { value: "", label: "All" },
  { value: "fatal", label: "Fatal" },
  { value: "error", label: "Error" },
  { value: "timeout", label: "Timeout" },
];

const sortValue = ({ key, descending }: Sort) => `${key} ${descending ? "down" : "up"}`;

/** Things the command palette and shortcuts can ask this screen to do. */
export type ExploreAction = "pick" | "search" | "save" | "csv" | "json";

interface Props {
  profiles: Profile[];
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
  onOpenSaved: (query: SavedQuery) => void;
  results: Results | null;
  running: boolean;
  error: string | null;
  onRun: () => void;
  onMore: () => void;
  onStop: () => void;
  /** Waiting for the user to accept a full download. */
  broad: boolean;
  onBroad: (go: boolean) => void;
  grouped: boolean;
  onGrouped: (grouped: boolean) => void;
  accountId: string | null;
  onLoaded: (names: string[], accountId: string | null) => void;
  action: ExploreAction | null;
  onActionDone: () => void;
  rules: Rule[];
  savedQueries: SavedQuery[];
  onSaved: () => Promise<SavedQuery[]>;
}

export function Explore(props: Props) {
  const { draft, setDraft, results, running, error, onRun, onMore, onStop, broad, onBroad, grouped, onGrouped, accountId, onLoaded, action, onActionDone } = props;
  const [severity, setSeverity] = useState<Severity | "">("");
  const [type, setType] = useState("");
  const [sort, setSort] = useState<Sort>({ key: "timestampMs", descending: true });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rows, setRows] = useState(ROWS);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [detailWidth, setDetailWidth] = useState(savedWidth);
  const [exportError, setExportError] = useState<string | null>(null);

  const request = results?.request;
  useEffect(() => {
    setSeverity("");
    setType("");
    setSelectedId(null);
    setRows(ROWS);
    setExportError(null);
  }, [request]);

  // FilterLogEvents doesn't say which account it read, so it comes from the log group list.
  const events = useMemo(() => (results?.events ?? []).map((e) => ({ ...e, accountId })), [results, accountId]);
  const groupCount = request?.logGroups.length ?? 0;
  const types = useMemo(() => [...new Set(events.flatMap((e) => e.errorType ?? []))].sort(), [events]);
  const visible = useMemo(
    () => sortEvents(events.filter((e) => (!severity || e.severity === severity) && (!type || e.errorType === type)), sort),
    [events, severity, type, sort],
  );
  const table = useMemo(
    () => (grouped ? groupEvents(visible, sort) : visible.map((e) => ({ key: e.id, events: [e] }))),
    [visible, grouped, sort],
  );
  const shown = useMemo(() => table.slice(0, rows), [table, rows]);
  const row = table.find((r) => r.events.some((e) => e.id === selectedId));
  const selected = row?.events.find((e) => e.id === selectedId);
  const partial = (results?.pending.length ?? 0) > 0;
  const step = (by: -1 | 1) => {
    const next = row && selected && row.events[row.events.indexOf(selected) + by];
    if (next) setSelectedId(next.id);
  };

  // Each view has one order that makes no sense in the other.
  useEffect(() => {
    setSort((s) => (s.key === (grouped ? "logStream" : "count") ? SORTS[0] : s));
  }, [grouped]);
  const ready = draft.profile !== "" && draft.logGroups.length > 0;

  const exportAs = async (format: string) => {
    setExportError(null);
    const contents = format === "csv" ? toCsv(visible) : JSON.stringify(visible.map(({ fingerprint: _, ...e }) => e), null, 2);
    try {
      await api.exportFile(`errors-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.${format}`, contents);
    } catch (e) {
      setExportError(errorText(e));
    }
  };

  useEffect(() => {
    if (!action) return;
    onActionDone();
    if (action === "pick") setPicking(true);
    else if (action === "save") setSaving(draft.logGroups.length > 0);
    else if (action === "search") document.querySelector<HTMLInputElement>(".searchbar input[type=search]")?.select();
    else if (visible.length > 0) void exportAs(action);
  });

  return (
    <main className="explore">
      <div className="top">
        <form className="searchbar" onSubmit={(e) => { e.preventDefault(); onRun(); }}>
          <LogGroupPicker
            profile={draft.profile} region={draft.region} selected={draft.logGroups} open={picking} setOpen={setPicking}
            onLoaded={onLoaded} onChange={(logGroups) => setDraft((d) => ({ ...d, logGroups }))}
          />
          <label className="segment search">
            <Icon name="search" />
            <input type="search" aria-label="Search error text" placeholder="Search error text" value={draft.search} spellCheck={false} onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))} />
          </label>
          <RangePicker range={draft.range} onChange={(range) => setDraft((d) => ({ ...d, range }))} />
          {running
            ? <button key="stop" type="button" className="run" onClick={onStop}>Stop</button>
            : <button key="run" type="submit" className="run primary" disabled={!ready}>Run Query</button>}
        </form>
        <CustomRange range={draft.range} onChange={(range) => setDraft((d) => ({ ...d, range }))} />
        {draft.saved && (
          <p className="from-saved">
            Using the saved query "{draft.saved.name}" and its rules. <button className="link" onClick={() => setDraft((d) => ({ ...d, saved: null }))}>Use my default rules</button>
          </p>
        )}
      </div>

      {(error ?? exportError) && <div className="notice bad" role="alert"><p>{error ?? exportError}</p></div>}

      {broad && (
        <div className="notice" role="alert">
          <p>AWS can't filter with one of your regular expression rules, so every log line in this time range would be downloaded and checked here. That can be slow, and AWS may charge for very large downloads.</p>
          <div className="actions"><button onClick={() => onBroad(false)}>Cancel</button><button className="primary" onClick={() => onBroad(true)}>Download and search</button></div>
        </div>
      )}

      <div className={selected ? "split" : "split closed"} style={{ "--detail": `${detailWidth}%` } as CSSProperties}>
        <div className="panel list">
          {(events.length > 0 || running) && (
            <div className="list-top">
              <div className="filters" role="group" aria-label="Severity">
                {SEVERITIES.map(({ value, label }) => {
                  const count = value ? events.filter((e) => e.severity === value).length : events.length;
                  return (value === "" || count > 0) && (
                    <button key={value} aria-pressed={severity === value} onClick={() => setSeverity(value)}>
                      {value && <i className={value} />}{label} <b>{count.toLocaleString()}</b>
                    </button>
                  );
                })}
              </div>
              {types.length > 1 && (
                <Menu
                  label="Error type" className="select type-filter" width={280} value={type} onChange={setType}
                  options={[{ value: "", label: "All types" }, ...types.map((t) => ({ value: t, label: t }))]}
                  filter={types.length > 8 ? "Find a type" : undefined}
                />
              )}
              {running && results && (
                <span className="progress" role="status">
                  {groupCount > 1 ? `Searched ${groupCount - results.pending.length} of ${groupCount} log groups` : "Searching"}
                </span>
              )}
            </div>
          )}
          <div className="results">
            {visible.length > 0 ? (
              <>
                <ErrorList rows={shown} grouped={grouped} partial={partial} selectedKey={row?.key ?? null} onSelect={(r) => setSelectedId(r?.events[0].id ?? null)} onStep={step} />
                <div className="more">
                  {table.length > rows ? <button onClick={() => setRows(rows + ROWS)}>Show more</button>
                    : running ? <span className="muted">Searching for more…</span>
                    : results?.pending.length ? <button onClick={onMore}>Load older errors</button>
                    : <span className="muted">No older errors in this time range</span>}
                </div>
              </>
            ) : (
              <Empty {...props} filtered={events.length > 0} onPick={() => setPicking(true)} onSave={() => setSaving(true)} />
            )}
          </div>
          {(events.length > 0 || running) && (
            <div className="list-foot">
              <div className="toggle" role="group" aria-label="View">
                <button aria-pressed={grouped} onClick={() => onGrouped(true)}>Grouped</button>
                <button aria-pressed={!grouped} onClick={() => onGrouped(false)}>Every event</button>
              </div>
              <Menu
                label="Sort" className="quiet" width={200} value={sortValue(sort)}
                onChange={(value) => setSort(SORTS.find((s) => sortValue(s) === value)!)}
                options={SORTS.filter((s) => s.key !== (grouped ? "logStream" : "count")).map((s) => ({ value: sortValue(s), label: s.label }))}
              ><Icon name="sort" /><span className="value">{SORTS.find((s) => sortValue(s) === sortValue(sort))!.label}</span></Menu>
              {visible.length > 0 && (
                <Menu
                  label="Export" action className="quiet export" width={170} value="" onChange={(format) => void exportAs(format)}
                  options={[{ value: "csv", label: "Export as CSV" }, { value: "json", label: "Export as JSON" }]}
                ><Icon name="download" />Export</Menu>
              )}
            </div>
          )}
        </div>
        {selected && <Divider width={detailWidth} onChange={setDetailWidth} />}
        {row && selected && results && <Detail key={row.key} request={results.request} event={selected} events={row.events} partial={partial} onStep={step} onClose={() => setSelectedId(null)} />}
      </div>

      {saving && <SaveDialog {...props} onClose={() => setSaving(false)} />}
    </main>
  );
}

function Empty({ profiles, draft, results, running, broad, error, onMore, filtered, savedQueries, onOpenSaved, onPick, onSave }: Props & {
  filtered: boolean;
  onPick: () => void;
  onSave: () => void;
}) {
  if (broad || (error && !results)) return null;
  if (filtered) return <div className="empty"><h2>No errors match these filters</h2><p>Choose another severity or error type.</p></div>;
  if (running) return <div className="empty"><h2>Looking for errors</h2><p>They'll appear here as they're found.</p></div>;
  if (profiles.length === 0) {
    return <div className="empty"><h2>No AWS profiles found</h2><p>Add one to ~/.aws/config, then reopen OnlyErrors.</p></div>;
  }
  if (error && results?.pending.length) {
    return <div className="empty"><h2>The search couldn't finish</h2><p>Fix the problem above, then try again.</p><button onClick={onMore}>Try again</button></div>;
  }
  if (results?.pending.length) {
    return <div className="empty"><h2>No errors so far</h2><p>The search stopped before it reached the end of the time range.</p><button onClick={onMore}>Continue search</button></div>;
  }
  if (results) {
    return (
      <div className="empty">
        <h2>No errors found</h2>
        <p>Nothing matched in this time range. Very recent logs can take a minute to appear.</p>
        <button onClick={onSave}>Save query</button>
      </div>
    );
  }
  if (draft.logGroups.length > 0) {
    return (
      <div className="empty">
        <h2>Ready to search {plural(draft.logGroups.length, "log group")}</h2>
        <p>Press Run Query, or save this setup for later.</p>
        <button onClick={onSave}>Save query</button>
      </div>
    );
  }
  return (
    <div className="empty">
      <h2>What went wrong?</h2>
      <p>Choose the log groups to check. You'll see their errors and nothing else.</p>
      <button className="primary" onClick={onPick}>Choose log groups</button>
      <p className="hint">or press <kbd>{keys("mod+K")}</kbd> and type a name</p>
      {savedQueries.length > 0 && (
        <div className="shortcuts">
          <h3>Or run a saved query</h3>
          <div className="card">
            {savedQueries.slice(0, 5).map((q) => (
              <button key={q.id} onClick={() => onOpenSaved(q)}><span>{q.name}</span><span className="muted">{describeRange(q.range)}</span></button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SaveDialog({ draft, rules, savedQueries, onSaved, setDraft, onClose }: Props & { onClose: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const existing = savedQueries.find((q) => q.name.toLowerCase() === name.trim().toLowerCase());

  const save = async () => {
    const query: SavedQuery = {
      id: existing?.id ?? null, name: name.trim(), region: draft.region, logGroups: draft.logGroups,
      range: draft.range, search: draft.search, rules,
    };
    try {
      await api.saveQuery(query);
      const all = await onSaved();
      const saved = all.find((q) => q.name === query.name);
      if (draft.saved && saved) setDraft((d) => ({ ...d, saved }));
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <dialog ref={(node) => { if (node && !node.open) node.showModal(); }} onClose={onClose} aria-labelledby="save-title">
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2 id="save-title">Save query</h2>
        <label htmlFor="query-name">Name</label>
        <input id="query-name" autoFocus className="field" value={name} placeholder="Lambda timeouts" onChange={(e) => setName(e.target.value)} />
        <p className="muted">{existing ? "This replaces the saved query with the same name." : "Saves the region, log groups, time range, search and detection rules on this computer."}</p>
        {error && <p className="bad-text" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!name.trim()}>{existing ? "Replace" : "Save"}</button>
        </div>
      </form>
    </dialog>
  );
}
