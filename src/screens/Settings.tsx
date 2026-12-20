import { useEffect, useRef, useState } from "react";
import { version } from "../../package.json";
import { api } from "../api";
import { DotGrid } from "../components/DotGrid";
import { Icon } from "../components/Icon";
import { LeftOut, leaveOutName } from "../components/LeftOut";
import { LineTester, useOutcome } from "../components/LineTester";
import { Menu } from "../components/Menu";
import { ruleName, RulesEditor } from "../components/RulesEditor";
import { errorText, PRESETS } from "../lib";
import { regionOptions } from "../regions";
import type { LeaveOut, Profile, Rule, Settings } from "../types";

const SECTIONS = [{ name: "General", icon: "settings" }, { name: "Detection rules", icon: "bug" }] as const;

interface Props {
  settings: Settings;
  profiles: Profile[];
  /** A newer version, if one is known. */
  update: string | null;
  onCheck: () => Promise<string | null>;
  onSave: (settings: Settings) => void;
  onBack: () => void;
}

/** What to put back, and what happened to it. */
interface Undo { change: Partial<Settings>; text: string }

export function SettingsScreen({ settings, profiles, update, onCheck, onSave, onBack }: Props) {
  const [section, setSection] = useState<(typeof SECTIONS)[number]["name"]>("General");
  const [draft, setDraft] = useState(settings);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState("");
  const [standard, setStandard] = useState<Rule[] | null>(null);
  const [standardOut, setStandardOut] = useState<LeaveOut[] | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  /** Goes up when every rule is replaced, so none stays open. */
  const [round, setRound] = useState(0);
  const latest = useRef(0);
  const tried = useOutcome(line, draft);

  useEffect(() => {
    api.defaultRules().then(setStandard, () => {});
    api.standardLeaveOut().then(setStandardOut, () => {});
  }, []);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved, draft]);

  /** Saves right away. A change that can't be saved stays on screen with the reason. */
  const change = async (next: Partial<Settings>, undo: Undo | null = null) => {
    const all = { ...draft, ...next };
    setDraft(all);
    setUndo(undo);
    const run = ++latest.current;
    // Anything still blank isn't a rule yet, and blank text would leave out every error.
    const kept = { ...all, rules: all.rules.filter((r) => r.pattern.trim()), leaveOut: all.leaveOut.filter((l) => l.kind !== "text" || l.text.trim()) };
    try {
      await api.saveSettings(kept);
      onSave(kept);
      if (run === latest.current) { setSaved(true); setError(null); }
    } catch (e) {
      if (run === latest.current) { setSaved(false); setError(errorText(e)); }
    }
  };

  const deleteRule = (index: number) => {
    const { pattern } = draft.rules[index];
    void change({ rules: draft.rules.filter((_, i) => i !== index) }, pattern.trim() ? { change: { rules: draft.rules }, text: `Deleted "${ruleName(pattern)}"` } : null);
  };
  const deleteLeaveOut = (index: number) => {
    const name = leaveOutName(draft.leaveOut[index]);
    void change({ leaveOut: draft.leaveOut.filter((_, i) => i !== index) }, name.trim() ? { change: { leaveOut: draft.leaveOut }, text: `Removed "${name}"` } : null);
  };
  const replaceRules = (next: Partial<Settings>, undo: Undo | null) => {
    setRound(round + 1);
    void change(next, undo);
  };
  /** The standard entries, followed by the user's own. */
  const standardList = standardOut && [...standardOut, ...draft.leaveOut.filter((l) => l.kind === "text")];
  const listChanged = standardOut?.some((s) => !draft.leaveOut.some((l) => l.kind === s.kind && l.enabled));
  const changed = standard && JSON.stringify(standard) !== JSON.stringify(draft.rules);

  return (
    <main className="screen">
      <DotGrid />
      <aside>
        <h1>Settings</h1>
        <nav aria-label="Settings">
          {SECTIONS.map(({ name, icon }) => (
            <button key={name} aria-current={section === name ? "page" : undefined} onClick={() => { setSection(name); setUndo(null); }}><Icon name={icon} />{name}</button>
          ))}
        </nav>
        <button className="back" onClick={onBack}><Icon name="chevron" />Back to errors</button>
      </aside>
      <div className="screen-body" key={section}>
        <div>
          {error && <div className="notice bad" role="alert"><p>Not saved. {error}</p></div>}
          {section === "General" ? (
            <>
              <section>
                <h2>When OnlyErrors opens</h2>
                <div className="card">
                  <div className="setting">
                    <span>Profile</span>
                    <Menu
                      label="Profile" width={260} value={draft.profile ?? ""} onChange={(profile) => void change({ profile: profile || null })}
                      options={[{ value: "", label: "First one found" }, ...profiles.map((p) => ({ value: p.name, label: p.name }))]}
                      filter={profiles.length > 8 ? "Find a profile" : undefined}
                    />
                  </div>
                  <div className="setting">
                    <span>Region</span>
                    <Menu
                      label="Region" width={300} value={draft.region ?? ""} onChange={(region) => void change({ region: region || null })}
                      options={[{ value: "", label: "The profile's own region" }, ...regionOptions(draft.region)]} filter="Find a region"
                    />
                  </div>
                  <div className="setting">
                    <span>Time range</span>
                    <Menu
                      label="Time range" value={String(draft.minutes)} onChange={(minutes) => void change({ minutes: Number(minutes) })}
                      options={PRESETS.map((p) => ({ value: String(p.minutes), label: p.label }))}
                    />
                  </div>
                  <label className="setting">
                    <span>Start with the log groups I searched last</span>
                    <input type="checkbox" role="switch" className="switch" checked={draft.reopen} onChange={(e) => void change({ reopen: e.target.checked })} />
                  </label>
                </div>
              </section>
              <Updates update={update} onCheck={onCheck} automatic={draft.checkUpdates} onAutomatic={(checkUpdates) => void change({ checkUpdates })} />
              <section>
                <h2>Your data</h2>
                <div className="card">
                  <div className="setting tall"><div><p>Settings and saved queries stay on this computer.</p><p className="muted">Log contents are never saved, unless you export them.</p></div></div>
                </div>
              </section>
            </>
          ) : (
            <>
              <section>
                <h2>Try a log line</h2>
                <LineTester line={line} onLine={setLine} {...tried} />
              </section>
              <section>
                <div className="section-head">
                  <h2>Detection rules</h2>
                  {changed && <button className="link" onClick={() => replaceRules({ rules: standard }, { change: { rules: draft.rules }, text: "Restored the standard rules" })}>Restore standard rules</button>}
                </div>
                <p className="muted">A line is an error when any of these match. Saved queries keep the rules they were saved with.</p>
                <RulesEditor key={round} rules={draft.rules} matched={tried.outcome?.verdict.matched ?? []} onChange={(rules) => void change({ rules })} onDelete={deleteRule} />
              </section>
              <section>
                <div className="section-head">
                  <h2>Left out</h2>
                  {listChanged && standardList && <button className="link" onClick={() => void change({ leaveOut: standardList }, { change: { leaveOut: draft.leaveOut }, text: "Restored the standard list" })}>Restore standard list</button>}
                </div>
                <p className="muted">OnlyErrors leaves these out to cut noise. Switch one off or remove it to see those lines when a rule matches.</p>
                <LeftOut list={draft.leaveOut} outcome={tried.outcome} onChange={(leaveOut) => void change({ leaveOut })} onDelete={deleteLeaveOut} />
              </section>
            </>
          )}
        </div>
      </div>
      <p className="saved-note" role="status">
        {undo ? <><span>{undo.text}</span><button className="link" onClick={() => replaceRules(undo.change, null)}>Undo</button></> : saved && <span>Saved</span>}
      </p>
    </main>
  );
}

function Updates({ update, onCheck, automatic, onAutomatic }: Pick<Props, "update" | "onCheck"> & { automatic: boolean; onAutomatic: (on: boolean) => void }) {
  const [state, setState] = useState<"" | "checking" | "latest" | "offline">("");
  const check = async () => {
    setState("checking");
    try {
      setState((await onCheck()) ? "" : "latest");
    } catch {
      setState("offline");
    }
  };
  const status =
    state === "checking" ? "Checking for updates…"
    : state === "offline" ? "Couldn't reach GitHub to check for updates."
    : update ? `Version ${update} is ready. Choose "Update and restart" at the top of the window.`
    : state === "latest" ? "You're on the latest version." : "";
  return (
    <section>
      <h2>Updates</h2>
      <div className="card">
        <div className="setting tall">
          <div><p>OnlyErrors {version}</p><p className="muted" role="status">{status}</p></div>
          <button disabled={state === "checking"} onClick={() => void check()}>Check now</button>
        </div>
        <label className="setting">
          <span>Tell me when there's a new version</span>
          <input type="checkbox" role="switch" className="switch" checked={automatic} onChange={(e) => onAutomatic(e.target.checked)} />
        </label>
        <div className="setting">
          <span>Release notes</span>
          <button className="link" onClick={() => void api.openDownloads()}>View on GitHub</button>
        </div>
      </div>
    </section>
  );
}
