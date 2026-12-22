import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { Draft, Results } from "../App";
import { Icon } from "../components/Icon";
import { Detail } from "../components/Detail";
import { Divider, savedWidth } from "../components/Divider";
import { ErrorList, ListHeader, Placeholders } from "../components/ErrorList";
import { LogGroupPicker } from "../components/LogGroupPicker";
import { Menu } from "../components/Menu";
import { SleepingBug } from "../components/SleepingBug";
import { CustomRange, RangePicker } from "../components/RangePicker";
import { describeRange, errorText, formatTime, groupEvents, ignoredBy, keys, needleOf, NEWEST_FIRST, plural, sortEvents, toCsv, withoutRepeats, type Sort } from "../lib";
import { progress } from "../search";
import type { LeaveOut, LogGroups, Profile, Rule, SavedQuery, Severity } from "../types";

const ROWS = 200;

const SEVERITIES: { value: Severity | ""; label: string }[] = [
  { value: "", label: "All" },
  { value: "fatal", label: "Fatal" },
  { value: "error", label: "Error" },
  { value: "timeout", label: "Timeout" },
];

/** Things the command palette and shortcuts can ask this screen to do. */
export type ExploreAction = "pick" | "search" | "save" | "csv" | "json";

interface Props {
  /** Where to put the controls below the list, when not in the list itself. */
  foot: HTMLElement | null;
  /** Another tab or screen is in front. */
  hidden: boolean;
  /** The user's own entries on it are applied here. */
  leaveOut: LeaveOut[];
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
  onLoaded: (found: LogGroups) => void;
  action: ExploreAction | null;
  onActionDone: () => void;
  rules: Rule[];
  savedQueries: SavedQuery[];
  onSaved: () => Promise<SavedQuery[]>;
}

/** One search. A tab that stays hidden isn't drawn again until it is shown. */
export const Explore = memo(ExploreTab, (before, after) => before.hidden && after.hidden);

function ExploreTab(props: Props) {
  const { foot, hidden, leaveOut, draft, setDraft, results, running, error, onRun, onMore, onStop, broad, onBroad, grouped, onGrouped, accountId, onLoaded, action, onActionDone } = props;
  const root = useRef<HTMLElement>(null);
  const [severity, setSeverity] = useState<Severity | "">("");
  const [type, setType] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
  const [sort, setSort] = useState<Sort>(NEWEST_FIRST);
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
    setShowIgnored(false);
    setSelectedId(null);
    setRows(ROWS);
    setExportError(null);
  }, [request]);

  // FilterLogEvents doesn't say which account it read, so it comes from the log group list.
  const found = useMemo(() => (results?.events ?? []).map((e) => ({ ...e, accountId })), [results, accountId]);
  const kept = useMemo(() => (leaveOut.some((l) => l.kind === "text") ? found.filter((e) => !ignoredBy(e.raw, leaveOut)) : found), [found, leaveOut]);
  const ignoredCount = found.length - kept.length;
  const events = showIgnored ? found : kept;
  // Filters what is already here while typing. Only a new search looks further.
  const needle = useDeferredValue(needleOf(draft.search));
  const searched = needleOf(request?.search ?? "");
  const narrower = needle.includes(searched);
  const matching = useMemo(() => withoutRepeats(needle ? events.filter((e) => e.raw.toLowerCase().includes(needle)) : events), [events, needle]);
  const groupCount = request?.logGroups.length ?? 0;
  const types = useMemo(() => [...new Set(withoutRepeats(events).flatMap((e) => e.errorType ?? []))].sort(), [events]);
  const visible = useMemo(
    () => sortEvents(matching.filter((e) => (!severity || e.severity === severity) && (!type || e.errorType === type)), sort),
    [matching, severity, type, sort],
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

  // Single events have no count to sort by.
  useEffect(() => {
    if (!grouped) setSort((s) => (s.key === "count" ? NEWEST_FIRST : s));
  }, [grouped]);
  const day = (ms: number) => formatTime(ms).slice(0, 10);
  const showDate = request !== undefined && day(request.startMs) !== day(request.endMs);
  const searching = running && results !== null;
  const groupsDone = groupCount - new Set(results?.pending.map((p) => p.logGroup)).size;
  const done = results ? Math.floor(progress(results.request, results.pending) * 100) : 0;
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
    else if (action === "search") root.current?.querySelector<HTMLInputElement>(".searchbar input[type=search]")?.select();
    else if (visible.length > 0) void exportAs(action);
  });

  const footer = (events.length > 0 || running) && (
    <>
      <div className="toggle" role="group" aria-label="View">
        <button aria-pressed={grouped} onClick={() => onGrouped(true)}>Grouped</button>
        <button aria-pressed={!grouped} onClick={() => onGrouped(false)}>Every event</button>
      </div>
      {visible.length > 0 && (
        <Menu
          label="Export" action className="quiet export" width={170} value="" onChange={(format) => void exportAs(format)}
          options={[{ value: "csv", label: "Export as CSV" }, { value: "json", label: "Export as JSON" }]}
        ><Icon name="download" />Export</Menu>
      )}
    </>
  );

  return (
    <main className="explore" hidden={hidden} ref={root}>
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

      {results !== null && results.missing.length > 0 && (
        <div className="notice" role="status">
          <p>{results.missing.length === 1 ? "Skipped a log group that no longer exists" : `Skipped ${results.missing.length} log groups that no longer exist`}: {results.missing.join(", ")}</p>
          <div className="actions"><button onClick={() => setDraft((d) => ({ ...d, logGroups: d.logGroups.filter((g) => !results.missing.includes(g)) }))} disabled={!draft.logGroups.some((g) => results.missing.includes(g))}>Remove from search</button></div>
        </div>
      )}

      {broad && (
        <div className="notice" role="alert">
          <p>AWS can't filter with one of your regular expression rules, so every log line in this time range would be downloaded and checked here. That can be slow, and AWS may charge for very large downloads.</p>
          <div className="actions"><button onClick={() => onBroad(false)}>Cancel</button><button className="primary" onClick={() => onBroad(true)}>Download and search</button></div>
        </div>
      )}

      <div className={selected ? "split" : "split closed"} style={{ "--detail": `${detailWidth}%` } as CSSProperties}>
        <div className="panel list">
          {searching && <Progress done={done} known={groupCount > 1 || done > 0} />}
          {(found.length > 0 || running) && (
            <div className="list-top">
              <div className="filters" role="group" aria-label="Severity">
                {SEVERITIES.map(({ value, label }) => {
                  const count = value ? matching.filter((e) => e.severity === value).length : matching.length;
                  return (value === "" || count > 0 || severity === value) && (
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
              {ignoredCount > 0 && (
                <span className="ignored">
                  {ignoredCount.toLocaleString()} on your leave-out list <button className="link" aria-pressed={showIgnored} onClick={() => setShowIgnored(!showIgnored)}>{showIgnored ? "Hide" : "Show"}</button>
                </span>
              )}
              {searching && (
                <span className="progress" role="status">
                  {groupCount > 1 ? `Searched ${groupsDone} of ${groupCount} log groups` : done > 0 ? `Searched ${done}% of the time range` : "Searching"}
                </span>
              )}
            </div>
          )}
          {matching.length > 0 && !narrower && (
            <p className="narrowed">These errors all contain "{request!.search.trim()}". <button className="link" disabled={!ready} onClick={onRun}>Run the query again</button> to look beyond them.</p>
          )}
          <div className="results">
            {(visible.length > 0 || (searching && found.length === 0)) && <ListHeader grouped={grouped} sort={sort} onSort={setSort} />}
            {visible.length > 0 ? (
              <>
                <ErrorList
                  rows={shown} source={results?.events} grouped={grouped} partial={partial} showDate={showDate} needle={needle}
                  selectedKey={row?.key ?? null} onSelect={(r) => setSelectedId(r?.events[0].id ?? null)} onStep={step}
                />
                <div className="more">
                  {table.length > rows ? <button onClick={() => setRows(rows + ROWS)}>Show more</button>
                    : running ? <span className="muted">Searching for more…</span>
                    : results?.pending.length ? <button onClick={onMore}>Load older errors</button>
                    : <span className="muted">No older errors in this time range</span>}
                </div>
              </>
            ) : searching && found.length === 0 ? <Placeholders grouped={grouped} /> : (
              <Empty {...props} filtered={events.length > 0} ignored={events.length === 0 && ignoredCount > 0} text={needle && matching.length === 0 ? draft.search.trim() : ""} complete={narrower && !partial} onPick={() => setPicking(true)} onSave={() => setSaving(true)} />
            )}
          </div>
          {footer && !foot && <div className="list-foot">{footer}</div>}
        </div>
        {selected && <Divider width={detailWidth} onChange={setDetailWidth} />}
        {row && selected && results && <Detail key={row.key} request={results.request} event={selected} events={row.events} partial={partial} onStep={step} onClose={() => setSelectedId(null)} />}
      </div>

      {footer && foot && !hidden && createPortal(footer, foot)}
      {saving && <SaveDialog {...props} onClose={() => setSaving(false)} />}
    </main>
  );
}

function Progress({ done, known }: { /** In percent. */ done: number; known: boolean }) {
  // One log group gives no way to tell how far along it is until it is split.
  return <div className={known ? "bar" : "bar unknown"} aria-hidden="true"><i style={known ? { width: `${Math.max(4, done)}%` } : undefined} /></div>;
}

function Empty({ profiles, draft, results, running, broad, error, onMore, onRun, filtered, ignored, text, complete, savedQueries, onOpenSaved, onPick, onSave }: Props & {
  /** Errors were found, but none are shown. */
  filtered: boolean;
  /** Everything found so far is on the leave-out list. */
  ignored: boolean;
  /** The search text, when that alone hides them. */
  text: string;
  /** Searching again for this text wouldn't find more. */
  complete: boolean;
  onPick: () => void;
  onSave: () => void;
}) {
  if (broad || (error && !results)) return null;
  if (filtered && text) {
    return (
      <div className="empty">
        <h2>No loaded errors contain "{text}"</h2>
        <p>{running ? "The search is still going." : complete ? "Every error in this search was checked. Try other text." : "There may be some that aren't loaded yet."}</p>
        {!running && !complete && <button className="primary" onClick={onRun}>Search for it</button>}
      </div>
    );
  }
  if (ignored) {
    return (
      <div className="empty">
        <h2>No other errors {running || results?.pending.length ? "so far" : "found"}</h2>
        <p>Everything that was found is on your leave-out list.</p>
        {!running && results!.pending.length > 0 && <button onClick={onMore}>Load older errors</button>}
      </div>
    );
  }
  if (filtered) return <div className="empty"><h2>No errors match these filters</h2><p>Choose another severity or error type.</p></div>;
  if (profiles.length === 0) {
    return <div className="empty"><h2>No AWS profiles found</h2><p>Add one to ~/.aws/config, then reopen OnlyErrors.</p></div>;
  }
  if (error && results?.pending.length) {
    return <div className="empty"><h2>The search couldn't finish</h2><p>Fix the problem above, then try again.</p><button onClick={onMore}>Try again</button></div>;
  }
  if (results?.pending.length) {
    return <div className="empty"><h2>No errors so far</h2><p>The search stopped before it reached the end of the time range.</p><button onClick={onMore}>Continue search</button></div>;
  }
  if (results && results.missing.length === results.request.logGroups.length) {
    return <div className="empty"><h2>Nothing to search</h2><p>The log groups you chose no longer exist in this region.</p><button onClick={onPick}>Choose log groups</button></div>;
  }
  if (results && !results.request.search.trim()) {
    return (
      <div className="empty">
        <SleepingBug />
        <h2>All clear</h2>
        <p>No errors in this time range. Very recent logs can take a minute to appear.</p>
        <button onClick={onSave}>Save query</button>
      </div>
    );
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
