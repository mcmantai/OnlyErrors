import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { version } from "../package.json";
import { api, isDemo } from "./api";
import { DEFAULT_RANGE, describeRange, errorText, fingerprint, forgetGroups, isMac, keepOf, keys, lastGroups, mergeEvents, PRESETS, rememberGroups, resolveRange, sameSearch } from "./lib";
import { loadLogGroups } from "./logGroups";
import { Menu } from "./components/Menu";
import { Palette, type Command } from "./components/Palette";
import { Icon } from "./components/Icon";
import { MAX_TABS, tabNames, Tabs } from "./components/Tabs";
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

/** One search and what it found. */
export interface Tab {
  id: number;
  /** The user's own name for it, or "" to name it after the search. */
  title: string;
  draft: Draft;
  results: Results | null;
  running: boolean;
  /** Waiting for the user to accept a full download. */
  broad: QueryRequest | null;
  error: string | null;
}
const newSearch = (id: number, draft: Draft): Tab => ({ id, title: "", draft, results: null, running: false, broad: null, error: null });

/** Log groups searched at the same time in one tab. AWS allows 5 to 25 calls a second. */
const PARALLEL = 3;
/** Errors to collect from one log group before waiting for "Load older errors". */
const PER_GROUP = 1000;

type Screen = "Explore" | "Saved Queries" | "Settings";

export default function App() {
  const [screen, setScreen] = useState<Screen>("Explore");
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [tabs, setTabs] = useState<Tab[]>(() => [
    newSearch(0, { profile: "", region: "", logGroups: [], range: DEFAULT_RANGE, search: "", saved: null }),
  ]);
  const [active, setActive] = useState(0);
  /** The tab whose name is being edited. */
  const [renaming, setRenaming] = useState<number | null>(null);
  /** Where the list's controls go when they share the bottom bar with the tabs. */
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  /** The AWS account behind each profile, once known. */
  const [accountIds, setAccountIds] = useState<Record<string, string>>({});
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
  const [startupError, setStartupError] = useState<string | null>(null);
  const lastTab = useRef(0);
  /** The latest search in each tab. Anything an earlier one finds is dropped. */
  const runs = useRef(new Map<number, number>());

  const tab = tabs.find((t) => t.id === active)!;
  const { draft, results, running } = tab;
  const patch = useCallback((id: number, change: Partial<Tab> | ((tab: Tab) => Partial<Tab>)) =>
    setTabs((all) => all.map((t) => (t.id === id ? { ...t, ...(typeof change === "function" ? change(t) : change) } : t))), []);
  const setDraftIn = (id: number): Dispatch<SetStateAction<Draft>> => (next) =>
    patch(id, (t) => ({ draft: typeof next === "function" ? next(t.draft) : next }));
  const setDraft = setDraftIn(active);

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
        const region = settings.region ?? profile?.region ?? "us-east-1";
        const logGroups = (settings.reopen && profile && lastGroups()[`${profile.name} ${region}`]) || [];
        patch(0, (t) => ({ draft: { ...t.draft, profile: profile?.name ?? "", region, logGroups, range: { kind: "relative", minutes: settings.minutes } } }));
      } catch (e) {
        setStartupError(errorText(e));
      }
    })();
  }, [refreshSaved, patch]);

  const checkUpdates = settings?.checkUpdates;
  useEffect(() => {
    if (!checkUpdates) return setUpdate(null);
    let current = true;
    // Being offline is not worth mentioning unless the user asked.
    api.checkForUpdate().then((found) => current && setUpdate(found), () => {});
    return () => { current = false; };
  }, [checkUpdates]);

  const lookForUpdate = async () => {
    const found = await api.checkForUpdate();
    setUpdate(found);
    setUpdateFailed(false);
    return found;
  };
  const checkNow = async () => {
    setUpdateNote("Checking for updates…");
    try {
      const found = await lookForUpdate();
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
    patch(active, { error: null });
    try {
      // If installing failed once, send the user to the download page instead.
      if (updateFailed) return await api.openDownloads();
      setUpdating(0);
      await api.installUpdate(setUpdating);
    } catch (e) {
      setUpdateFailed(true);
      setUpdating(null);
      patch(active, { error: errorText(e) });
    }
  };

  const startRun = (id: number) => {
    const run = (runs.current.get(id) ?? 0) + 1;
    runs.current.set(id, run);
    return () => runs.current.get(id) === run;
  };

  /** Anything already found stays, and the search can be continued later. */
  const stop = (id = active) => {
    startRun(id);
    patch(id, { running: false });
  };

  /** Drops results that no longer match the selected account, and any search in flight. */
  const clearResults = (id = active) => {
    const current = startRun(id);
    patch(id, { running: false, results: null, broad: null, error: null });
    return current;
  };

  const newTab = () => {
    if (tabs.length >= MAX_TABS) return;
    const id = ++lastTab.current;
    setTabs([...tabs, newSearch(id, { ...draft, logGroups: [], search: "", saved: null })]);
    showTab(id);
  };
  const showTab = (id: number) => {
    setActive(id);
    setScreen("Explore");
  };
  const closeTab = (id = active) => {
    if (tabs.length < 2) return;
    runs.current.delete(id);
    const index = tabs.findIndex((t) => t.id === id);
    if (id === active) setActive((tabs[index + 1] ?? tabs[index - 1]).id);
    setTabs(tabs.filter((t) => t.id !== id));
  };

  const changeAccount = (change: { profile?: string; region?: string }) => {
    clearResults();
    const ownRegion = change.profile && profiles.find((p) => p.name === change.profile)?.region;
    setDraft((d) => ({ ...d, ...(ownRegion ? { region: ownRegion } : {}), ...change, logGroups: [], saved: null }));
  };

  const execute = async (id: number, request: QueryRequest, previous: Results | null) => {
    const current = startRun(id);
    const left = new Set<Pending>(
      previous ? previous.pending.map((p) => ({ ...p })) : request.logGroups.map((logGroup) => ({ logGroup, token: null })),
    );
    const queue = [...left];
    let events = previous?.events ?? [];
    let missing = previous?.missing ?? [];
    const publish = () => patch(id, { results: { request, events, missing, pending: [...left].map((p) => ({ ...p })) } });

    patch(id, { running: true, broad: null, error: null });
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
      if (current()) patch(id, { running: false });
    } catch (e) {
      if (!current()) return;
      stop(id);
      patch(id, { error: errorText(e) });
    }
  };

  const run = async (from: Draft = draft, id = active) => {
    if (!settings || !from.profile || from.logGroups.length === 0) return;
    const { profile, region, logGroups, search } = from;
    const rules = from.saved?.rules ?? settings.rules;
    const request = { profile, region, logGroups, search, rules, keep: keepOf(settings.leaveOut), ...resolveRange(from.range) };
    if (settings.reopen) rememberGroups(`${profile} ${region}`, logGroups);
    const current = clearResults(id);
    try {
      const needsConsent = await api.needsFullDownload(rules);
      if (!current()) return;
      if (needsConsent) patch(id, { broad: request });
      else void execute(id, request, null);
    } catch (e) {
      if (current()) patch(id, { error: errorText(e) });
    }
  };

  const openSaved = (query: SavedQuery) => {
    const next: Draft = {
      profile: draft.profile, region: query.region, logGroups: query.logGroups,
      range: query.range, search: query.search, saved: query,
    };
    setDraft(next);
    setScreen("Explore");
    void run(next);
  };

  const onLoaded = useCallback((profile: string, region: string, found: LogGroups) => {
    setGroups({ ...found, account: `${profile} ${region}` });
    const { accountId } = found;
    if (accountId) setAccountIds((all) => ({ ...all, [profile]: accountId }));
  }, []);
  const listed = groups?.account === `${draft.profile} ${draft.region}` ? groups : null;
  // The log group menu does this too, but only while it is on screen.
  useEffect(() => {
    if (!draft.profile || !draft.region || listed) return;
    let current = true;
    // The menu reports what went wrong. Opening the palette tries again.
    loadLogGroups(draft.profile, draft.region).then((found) => current && onLoaded(draft.profile, draft.region, found), () => {});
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
    // Search bars using it follow the edit, unless they hold changes of their own.
    setTabs((all) => all.map((t) => (t.draft.saved?.id !== after.id ? t : {
      ...t,
      draft: {
        ...t.draft, saved: after,
        ...(sameSearch(t.draft, before) ? { region: after.region, logGroups: after.logGroups, range: after.range, search: after.search } : {}),
      },
    })));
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
    if (value === "manage") return setScreen("Saved Queries");
    const query = savedQueries.find((q) => String(q.id) === value);
    if (query) openSaved(query);
  };

  const explore = (next: ExploreAction) => {
    setScreen("Explore");
    setAction(next);
  };
  const go = (next: Draft) => {
    setDraft(next);
    setScreen("Explore");
    void run(next);
  };

  const ready = draft.profile !== "" && draft.logGroups.length > 0;
  const actions: (Command & { keys?: string })[] = [
    running
      ? { value: "stop", label: "Stop searching", keys: "mod+Enter", run: () => stop() }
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
    ...(tabs.length < MAX_TABS ? [{ value: "new-tab", label: "New tab", keys: "mod+T", run: newTab }] : []),
    ...(tabs.length > 1 && screen === "Explore" ? [{ value: "close-tab", label: "Close tab", keys: "mod+W", run: () => closeTab() }, { value: "rename-tab", label: "Rename tab", run: () => setRenaming(active) }] : []),
    { value: "explore", label: "Go to errors", keys: "mod+1", run: () => setScreen("Explore") },
    { value: "saved", label: "Go to saved queries", keys: "mod+2", run: () => setScreen("Saved Queries") },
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
    ...tabs.filter((t) => t.id !== active).map((t) => ({ value: `tab ${t.id}`, group: "Go to tab", label: tabNames(tabs).get(t.id)!, run: () => showTab(t.id) })),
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
    if (!(e.metaKey || e.ctrlKey) || e.altKey || !settings || document.querySelector("dialog[open], .editor")) return;
    if (e.ctrlKey && e.key === "Tab" && !palette && tabs.length > 1) {
      e.preventDefault();
      const index = tabs.indexOf(tab) + (e.shiftKey ? -1 : 1);
      return showTab(tabs[(index + tabs.length) % tabs.length].id);
    }
    if (e.shiftKey) return;
    const key = e.key.toLowerCase();
    // Closing the window from another screen would lose every tab.
    if (key === "w" && tabs.length > 1 && (palette || screen !== "Explore")) {
      e.preventDefault();
      setPalette(false);
      return palette ? undefined : setScreen("Explore");
    }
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
  const showTabs = screen === "Explore" && tabs.length > 1;

  return (
    <div className={`app${isMac ? " mac" : ""}${showTabs ? " tabbed" : ""}`}>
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
            <button className="update" disabled={updating !== null} onClick={runUpdate} title={updateFailed ? "The update failed" : `Version ${update} is ready`}>
              <Icon name="download" />
              {updating === null ? (updateFailed ? "Download from GitHub" : "Update and restart")
                : updating < 100 ? `Downloading ${updating}%` : "Installing…"}
            </button>
          )}
          {tabs.length === 1 && <button className="nav" aria-label="New tab" title={`New tab (${keys("mod+T")})`} onClick={newTab}><Icon name="plus" /></button>}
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
          <button className={screen === "Settings" ? "nav on" : "nav"} aria-label="Settings" title={`Settings (${keys("mod+,")})`} aria-current={screen === "Settings" ? "page" : undefined} onClick={() => setScreen(screen === "Settings" ? "Explore" : "Settings")}><Icon name="settings" /></button>
        </nav>
        <p className="update-note" role="status">{updateNote}</p>
      </header>
      {showTabs && (
        <div className="bottom-bar">
          <Tabs
            tabs={tabs} active={active} leaveOut={settings.leaveOut} onPick={setActive} onClose={closeTab} onNew={newTab}
            renaming={renaming} onRenaming={setRenaming} onRename={(id, title) => patch(id, { title })}
          />
          <div className="foot-slot" ref={setFoot} />
        </div>
      )}
      {/* Every tab stays loaded, also behind the other screens, so filters and the open error are kept. */}
      {tabs.map(({ id, draft, results, running, broad, error }) => (
        <Explore
          key={id} foot={foot} hidden={screen !== "Explore" || id !== active} leaveOut={settings.leaveOut}
          profiles={profiles} draft={draft} setDraft={setDraftIn(id)} onOpenSaved={openSaved}
          results={results} running={running} error={error} onRun={() => void run()} onStop={() => stop(id)}
          onMore={() => results && void execute(id, results.request, results)}
          broad={broad !== null} onBroad={(go) => (go && broad ? void execute(id, broad, null) : patch(id, { broad: null }))}
          grouped={grouped} onGrouped={changeGrouped}
          accountId={accountIds[draft.profile] ?? null} onLoaded={(found) => onLoaded(draft.profile, draft.region, found)}
          action={id === active ? action : null} onActionDone={() => setAction(null)}
          rules={draft.saved?.rules ?? settings.rules} savedQueries={savedQueries}
          onSaved={refreshSaved}
        />
      ))}
      {screen === "Saved Queries" && <Saved queries={savedQueries} current={draft.saved?.id ?? null} onOpen={openSaved} onChange={refreshSaved} onEdit={editSaved} profile={draft.profile} rules={settings.rules} onBack={() => setScreen("Explore")} />}
      {screen === "Settings" && <SettingsScreen
        settings={settings} profiles={profiles} update={update} onCheck={lookForUpdate} onSave={(next) => { if (!next.reopen) forgetGroups(); setSettings(next); }} onBack={() => setScreen("Explore")}
      />}
      {palette && <Palette commands={commands()} findGroups={listed?.truncated ? findGroups : undefined} onClose={() => setPalette(false)} onSearch={(logGroups) => go({ ...draft, logGroups, saved: null })} />}
    </div>
  );
}
