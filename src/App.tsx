import { useCallback, useEffect, useRef, useState } from "react";
import { version } from "../package.json";
import { api, isDemo } from "./api";
import { DEFAULT_RANGE, describeRange, errorText, fingerprint, isMac, keys, mergeEvents, PRESETS, resolveRange, sameSearch } from "./lib";
import { loadLogGroups } from "./logGroups";
import { Menu } from "./components/Menu";
import { Palette, type Command } from "./components/Palette";
import { Icon } from "./components/Icon";
import { regionName, regionOptions } from "./regions";
import { Explore, type ExploreAction } from "./screens/Explore";
import { Saved } from "./screens/Saved";
import { SettingsScreen } from "./screens/Settings";
import type { ErrorEvent, LogGroups, Pending, Profile, QueryRequest, SavedQuery, Settings, TimeRange } from "./types";

export interface Draft {
  profile: string;
  region: string;
  logGroups: string[];
  range: TimeRange;
  search: string;
  /** The saved query this came from. Its own rules apply instead of the defaults. */
  saved: SavedQuery | null;
}

export interface Results {
  request: QueryRequest;
  events: ErrorEvent[];
  /** Log groups not searched to the end yet, because of Stop, an error or a full page. */
  pending: Pending[];
  /** Log groups that were skipped because they no longer exist. */
  missing: string[];
}

/** Log groups searched at the same time. AWS allows 5 to 25 calls a second. */
const PARALLEL = 3;
/** Errors to collect from one log group before waiting for "Load older errors". */
const PER_GROUP = 1000;

type Screen = "Explore" | "Saved Queries" | "Settings";

export default function App() {
  const [screen, setScreen] = useState<Screen>("Explore");
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [draft, setDraft] = useState<Draft>({
    profile: "", region: "", logGroups: [], range: DEFAULT_RANGE, search: "", saved: null,
  });
  const [results, setResults] = useState<Results | null>(null);
  const [running, setRunning] = useState(false);
  const [broad, setBroad] = useState<QueryRequest | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  /** Every log group in one account and region, for the command palette. */
  const [groups, setGroups] = useState<(LogGroups & { account: string }) | null>(null);
  const [grouped, setGrouped] = useState(() => localStorage.getItem("grouped") !== "no");
  const [update, setUpdate] = useState<string | null>(null);
  /** Percentage downloaded, once the user starts the update. */
  const [updating, setUpdating] = useState<number | null>(null);
  const [updateFailed, setUpdateFailed] = useState(false);
  /** The answer to a check the user asked for. */
  const [updateNote, setUpdateNote] = useState("");
  const [palette, setPalette] = useState(false);
  const [action, setAction] = useState<ExploreAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const latestRun = useRef(0);
  /** Set while Settings holds changes that aren't saved. Says whether saving worked. */
  const saveSettings = useRef<(() => Promise<boolean>) | null>(null);
  /** What to do once the user has saved or discarded those changes. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  /** Read by a search that waited for new settings to be saved. */
  const rulesNow = useRef<Settings["rules"]>([]);
  if (settings) rulesNow.current = settings.rules;

  const leave = (then: () => void) => {
    if (saveSettings.current) setLeaving(() => then);
    else then();
  };
  const finishLeaving = async (save: boolean) => {
    const then = leaving;
    setLeaving(null);
    // Settings says what went wrong if saving fails, so stay there.
    if (save && !(await saveSettings.current?.())) return;
    saveSettings.current = null;
    then?.();
  };

  const refreshSaved = useCallback(async () => {
    const queries = await api.savedQueries();
    setSavedQueries(queries);
    return queries;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [profiles, settings] = await Promise.all([api.profiles(), api.settings(), refreshSaved()]);
        setProfiles(profiles);
        setSettings(settings);
        const profile = profiles.find((p) => p.name === settings.profile) ?? profiles[0];
        setDraft((d) => ({ ...d, profile: profile?.name ?? "", region: settings.region ?? profile?.region ?? "us-east-1" }));
      } catch (e) {
        setStartupError(errorText(e));
      }
    })();
  }, [refreshSaved]);

  const checkUpdates = settings?.checkUpdates;
  useEffect(() => {
    if (!checkUpdates) return setUpdate(null);
    let current = true;
    // Being offline is not worth mentioning unless the user asked.
    api.checkForUpdate().then((found) => current && setUpdate(found), () => {});
    return () => { current = false; };
  }, [checkUpdates]);

  const checkNow = async () => {
    setUpdateNote("Checking for updates…");
    try {
      const found = await api.checkForUpdate();
      setUpdate(found);
      setUpdateFailed(false);
      setUpdateNote(found ? "" : `You're on the latest version (${version})`);
    } catch {
      setUpdateNote("Couldn't reach GitHub to check for updates");
    }
  };
  useEffect(() => {
    if (!updateNote || updateNote.endsWith("…")) return;
    const timer = setTimeout(() => setUpdateNote(""), 8000);
    return () => clearTimeout(timer);
  }, [updateNote]);

  const runUpdate = async () => {
    setError(null);
    try {
      // If installing failed once, send the user to the download page instead.
      if (updateFailed) return await api.openDownloads();
      setUpdating(0);
      await api.installUpdate(setUpdating);
    } catch (e) {
      setUpdateFailed(true);
      setUpdating(null);
      setError(errorText(e));
    }
  };

  /** Anything already found stays, and the search can be continued later. */
  const stop = () => {
    latestRun.current++;
    setRunning(false);
  };

  /** Drops results that no longer match the selected account, and any search in flight. */
  const clearResults = () => {
    stop();
    setResults(null);
    setBroad(null);
    setError(null);
  };

  const changeAccount = (change: { profile?: string; region?: string }) => {
    clearResults();
    if (change.profile) setAccountId(null);
    const ownRegion = change.profile && profiles.find((p) => p.name === change.profile)?.region;
    setDraft((d) => ({ ...d, ...(ownRegion ? { region: ownRegion } : {}), ...change, logGroups: [], saved: null }));
  };

  const execute = async (request: QueryRequest, previous: Results | null) => {
    const run = ++latestRun.current;
    const current = () => run === latestRun.current;
    const left = new Set<Pending>(
      previous ? previous.pending.map((p) => ({ ...p })) : request.logGroups.map((logGroup) => ({ logGroup, token: null })),
    );
    const queue = [...left];
    let events = previous?.events ?? [];
    let missing = previous?.missing ?? [];
    const publish = () => setResults({ request, events, missing, pending: [...left].map((p) => ({ ...p })) });

    setRunning(true);
    setBroad(null);
    setError(null);
    publish();

    const worker = async () => {
      for (let group = queue.shift(); group; group = queue.shift()) {
        let found = 0;
        do {
          const step = await api.search(request, group);
          if (!current()) return;
          events = mergeEvents(events, step.events.map((e) => ({ ...e, accountId: null, fingerprint: fingerprint(e) })));
          found += step.events.length;
          if (step.missing) missing = [...missing, group.logGroup];
          group.token = step.token;
          if (!step.token) left.delete(group);
          publish();
        } while (group.token && found < PER_GROUP);
      }
    };
    try {
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      if (current()) setRunning(false);
    } catch (e) {
      if (!current()) return;
      stop();
      setError(errorText(e));
    }
  };

  const run = async (from: Draft = draft) => {
    if (!settings || !from.profile || from.logGroups.length === 0) return;
    const { profile, region, logGroups, search } = from;
    const rules = from.saved?.rules ?? rulesNow.current;
    const request = { profile, region, logGroups, search, rules, ...resolveRange(from.range) };
    clearResults();
    const run = latestRun.current;
    try {
      const needsConsent = await api.needsFullDownload(rules);
      if (run !== latestRun.current) return;
      if (needsConsent) setBroad(request);
      else void execute(request, null);
    } catch (e) {
      if (run === latestRun.current) setError(errorText(e));
    }
  };

  const openSaved = (query: SavedQuery) => leave(() => {
    const next: Draft = {
      profile: draft.profile, region: query.region, logGroups: query.logGroups,
      range: query.range, search: query.search, saved: query,
    };
    setDraft(next);
    setScreen("Explore");
    void run(next);
  });

  const account = `${draft.profile} ${draft.region}`;
  const onLoaded = useCallback((found: LogGroups) => {
    setGroups({ ...found, account });
    if (found.accountId) setAccountId(found.accountId);
  }, [account]);
  const listed = groups?.account === account ? groups : null;
  // The log group menu does this too, but only while it is on screen.
  useEffect(() => {
    if (!draft.profile || !draft.region || listed) return;
    let current = true;
    // The menu reports what went wrong. Opening the palette tries again.
    loadLogGroups(draft.profile, draft.region).then((found) => current && onLoaded(found), () => {});
    return () => { current = false; };
  }, [draft.profile, draft.region, listed, palette, onLoaded]);

  const changeGrouped = (next: boolean) => {
    localStorage.setItem("grouped", next ? "yes" : "no");
    setGrouped(next);
  };

  // Looked up again, as it may have been edited or deleted since it was opened.
  const inUse = savedQueries.find((q) => q.id === draft.saved?.id);
  const changed = inUse && draft.logGroups.length > 0 && !sameSearch(draft, inUse) ? inUse : null;

  const editSaved = async (before: SavedQuery, after: SavedQuery) => {
    await api.saveQuery(after);
    await refreshSaved();
    // The search bar follows the edit, unless it holds changes of its own.
    setDraft((d) => (d.saved?.id !== after.id ? d : {
      ...d, saved: after,
      ...(sameSearch(d, before) ? { region: after.region, logGroups: after.logGroups, range: after.range, search: after.search } : {}),
    }));
  };
  const updateSaved = async (query: SavedQuery) => {
    const after = { ...query, region: draft.region, logGroups: draft.logGroups, range: draft.range, search: draft.search };
    try {
      await editSaved(query, after);
      setUpdateNote(`Updated "${query.name}"`);
    } catch (e) {
      setUpdateNote(`Couldn't update "${query.name}". ${errorText(e)}`);
    }
  };
  const saveLabel = inUse ? "Save as new query" : "Save this query";

  const pickSaved = (value: string) => {
    if (value === "update" && changed) return void updateSaved(changed);
    if (value === "save") return explore("save");
    if (value === "manage") return leave(() => setScreen("Saved Queries"));
    const query = savedQueries.find((q) => String(q.id) === value);
    if (query) openSaved(query);
  };

  const explore = (next: ExploreAction) => leave(() => {
    setScreen("Explore");
    setAction(next);
  });
  const go = (next: Draft) => leave(() => {
    setDraft(next);
    setScreen("Explore");
    void run(next);
  });

  const ready = draft.profile !== "" && draft.logGroups.length > 0;
  const actions: (Command & { keys?: string })[] = [
    running
      ? { value: "stop", label: "Stop searching", keys: "mod+Enter", run: stop }
      : { value: "run", label: "Run query", keys: "mod+Enter", run: () => (ready ? go(draft) : explore("pick")) },
    { value: "pick", label: "Choose log groups", keys: "mod+L", run: () => explore("pick") },
    { value: "search", label: "Search error text", keys: "mod+F", run: () => explore("search") },
    ...(draft.logGroups.length > 0 ? [{ value: "save", label: saveLabel, keys: "mod+S", run: () => explore("save") }] : []),
    ...(changed ? [{ value: "update-query", label: `Update "${changed.name}"`, run: () => void updateSaved(changed) }] : []),
    ...(screen === "Explore" && results?.events.length ? [
      { value: "group", label: grouped ? "Show every event" : "Group repeated errors", keys: "mod+G", run: () => changeGrouped(!grouped) },
      { value: "csv", label: "Export as CSV", keys: "mod+E", run: () => explore("csv") },
      { value: "json", label: "Export as JSON", run: () => explore("json") },
    ] : []),
    { value: "explore", label: "Go to errors", keys: "mod+1", run: () => leave(() => setScreen("Explore")) },
    { value: "saved", label: "Go to saved queries", keys: "mod+2", run: () => leave(() => setScreen("Saved Queries")) },
    { value: "settings", label: "Go to settings", keys: "mod+,", run: () => setScreen("Settings") },
    ...(updating === null ? [{ value: "update", label: "Check for updates", run: () => void checkNow() }] : []),
  ].map((a) => ({ ...a, group: "Actions", shortcut: "keys" in a && a.keys ? keys(a.keys) : undefined }));

  const groupCommand = (name: string): Command => ({
    value: `group ${name}`, group: "Show errors in", label: name, hidden: true, tickable: true, logGroup: name,
    run: () => go({ ...draft, logGroups: [name], saved: null }),
  });
  const findGroups = async (text: string) => (await loadLogGroups(draft.profile, draft.region, text)).names.map(groupCommand);

  const commands = (): Command[] => [
    ...actions,
    ...savedQueries.map((q) => ({ value: `saved ${q.id}`, group: "Run a saved query", label: q.name, run: () => openSaved(q) })),
    ...PRESETS.map((p) => ({
      value: `range ${p.minutes}`, group: "Time range", label: p.label,
      run: () => {
        const next: Draft = { ...draft, range: { kind: "relative", minutes: p.minutes } };
        if (ready) go(next);
        else setDraft(next);
      },
    })),
    ...(listed?.names ?? []).map(groupCommand),
    ...profiles.filter((p) => p.name !== draft.profile).map((p) => ({
      value: `profile ${p.name}`, group: "Switch profile", label: p.name, hidden: true, run: () => changeAccount({ profile: p.name }),
    })),
    ...regionOptions(null).filter((o) => o.value !== draft.region).map((o) => ({
      ...o, value: `region ${o.value}`, group: "Switch region", hidden: true, run: () => changeAccount({ region: o.value }),
    })),
  ];

  const onShortcut = useRef<(e: KeyboardEvent) => void>(() => {});
  onShortcut.current = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !settings || document.querySelector("dialog[open], .editor")) return;
    const key = e.key.toLowerCase();
    if (key === "k") {
      e.preventDefault();
      if (!e.repeat) setPalette(!palette);
      return;
    }
    const found = !palette && actions.find((a) => a.keys?.toLowerCase() === `mod+${key}`);
    if (!found) return;
    e.preventDefault();
    if (!e.repeat) found.run();
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onShortcut.current(e);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  if (startupError) return <main className="startup"><h1>OnlyErrors couldn't start</h1><p>{startupError}</p></main>;
  if (!settings) return null;

  return (
    <div className={isMac ? "app mac" : "app"}>
      <header className="topbar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <svg viewBox="2 8 96 88" width="22" height="20" aria-hidden="true">
            <path className="legs" d="M27 45 10 34M27 62H6M30 77 14 90M73 45 90 34M73 62H94M70 77 86 90" />
            <path className="head" d="M31 31a19 19 0 0 1 38 0Z" />
            <path className="body" d="M27 38h46v27a23 27 0 0 1-46 0Z" />
          </svg>
          <span>Only<b>Errors</b></span> <small>({version})</small>
        </div>
        <div className="account">
          <Menu
            label="Profile" className="account-part" width={260} value={draft.profile} onChange={(profile) => changeAccount({ profile })}
            options={profiles.map((p) => ({ value: p.name, label: p.name, detail: p.region ?? undefined }))}
            filter={profiles.length > 8 ? "Find a profile" : undefined}
          >
            <Icon name="user" /><span className="value">{draft.profile || "No profiles"}</span>
          </Menu>
          <Menu
            label="Region" className="account-part" width={300} value={draft.region} onChange={(region) => changeAccount({ region })}
            options={regionOptions(draft.region)} filter="Find a region"
          >
            <Icon name="globe" /><span className="value">{regionName(draft.region)} <small>{draft.region}</small></span>
          </Menu>
        </div>
        {isDemo && <span className="demo">Demo data</span>}
        <nav aria-label="Main">
          {update && (
            <button className="update" disabled={updating !== null} onClick={() => leave(() => void runUpdate())} title={updateFailed ? "The update failed" : `Version ${update} is ready`}>
              <Icon name="download" />
              {updating === null ? (updateFailed ? "Download from GitHub" : "Update and restart")
                : updating < 100 ? `Downloading ${updating}%` : "Installing…"}
            </button>
          )}
          <Menu
            label="Saved queries" action iconOnly className={screen === "Saved Queries" ? "nav on" : "nav"} width={300} value="" onChange={pickSaved}
            options={[
              ...(changed ? [{ value: "update", label: `Update "${changed.name}"` }] : []),
              ...(draft.logGroups.length > 0 ? [{ value: "save", label: saveLabel, shortcut: keys("mod+S") }] : []),
              { value: "manage", label: "Manage saved queries", shortcut: keys("mod+2") },
              ...savedQueries.map((q) => ({ value: String(q.id), group: "Run", label: q.name, detail: describeRange(q.range) })),
            ]}
            filter={savedQueries.length > 8 ? "Find a saved query" : undefined}
          >
            <Icon name="bookmark" />
          </Menu>
          <button className={palette ? "nav on" : "nav"} aria-label="Commands" aria-haspopup="dialog" title={`All commands (${keys("mod+K")})`} onClick={() => setPalette(true)}><Icon name="menu" /></button>
          <button className={screen === "Settings" ? "nav on" : "nav"} aria-label="Settings" title={`Settings (${keys("mod+,")})`} aria-current={screen === "Settings" ? "page" : undefined} onClick={() => (screen === "Settings" ? leave(() => setScreen("Explore")) : setScreen("Settings"))}><Icon name="settings" /></button>
        </nav>
        <p className="update-note" role="status">{updateNote}</p>
      </header>
      {screen === "Explore" && (
        <Explore
          profiles={profiles} draft={draft} setDraft={setDraft} onOpenSaved={openSaved}
          results={results} running={running} error={error} onRun={() => void run()} onStop={stop}
          onMore={() => results && void execute(results.request, results)}
          broad={broad !== null} onBroad={(go) => (go && broad ? void execute(broad, null) : setBroad(null))}
          grouped={grouped} onGrouped={changeGrouped}
          accountId={accountId} onLoaded={onLoaded} action={action} onActionDone={() => setAction(null)}
          rules={draft.saved?.rules ?? settings.rules} savedQueries={savedQueries}
          onSaved={refreshSaved}
        />
      )}
      {screen === "Saved Queries" && <Saved queries={savedQueries} onOpen={openSaved} onChange={refreshSaved} onEdit={editSaved} profile={draft.profile} rules={settings.rules} onExplore={() => setScreen("Explore")} />}
      {screen === "Settings" && <SettingsScreen
        onBack={() => leave(() => setScreen("Explore"))} settings={settings} profiles={profiles} unsaved={saveSettings}
        onSave={(saved) => { rulesNow.current = saved.rules; setSettings(saved); }}
      />}
      {leaving && (
        <dialog ref={(node) => { if (node && !node.open) node.showModal(); }} onClose={() => setLeaving(null)} aria-labelledby="unsaved-title">
          <form onSubmit={(e) => { e.preventDefault(); void finishLeaving(true); }}>
            <h2 id="unsaved-title">You have unsaved changes</h2>
            <p className="muted">Save your changes to Settings, or they will be lost.</p>
            <div className="actions">
              <button type="button" onClick={() => setLeaving(null)}>Keep editing</button>
              <button type="button" onClick={() => void finishLeaving(false)}>Discard</button>
              <button type="submit" className="primary">Save</button>
            </div>
          </form>
        </dialog>
      )}
      {palette && <Palette commands={commands()} findGroups={listed?.truncated ? findGroups : undefined} onClose={() => setPalette(false)} onSearch={(logGroups) => go({ ...draft, logGroups, saved: null })} />}
    </div>
  );
}
