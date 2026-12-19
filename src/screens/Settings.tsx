import { useEffect, useState, type RefObject } from "react";
import { api } from "../api";
import { RulesEditor } from "../components/RulesEditor";
import { Icon } from "../components/Icon";
import { errorText } from "../lib";
import { Menu } from "../components/Menu";
import { regionOptions } from "../regions";
import type { Profile, Settings } from "../types";

interface Props {
  settings: Settings;
  profiles: Profile[];
  onSave: (settings: Settings) => void;
  onBack: () => void;
  /** Holds a way to save while there are unsaved changes, so leaving can offer it. */
  unsaved: RefObject<(() => Promise<boolean>) | null>;
}

export function SettingsScreen({ settings, profiles, onSave, onBack, unsaved }: Props) {
  const [draft, setDraft] = useState(settings);
  const [status, setStatus] = useState<{ bad: boolean; text: string } | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const change = (next: Partial<Settings>) => { setDraft({ ...draft, ...next }); setStatus(null); };

  const save = async () => {
    try {
      await api.saveSettings(draft);
      onSave(draft);
      setStatus({ bad: false, text: "Saved" });
      return true;
    } catch (e) {
      setStatus({ bad: true, text: errorText(e) });
      return false;
    }
  };

  useEffect(() => {
    unsaved.current = dirty ? save : null;
    return () => { unsaved.current = null; };
  });

  return (
    <main className="page">
      <header><button className="quiet back" onClick={onBack}><Icon name="chevron" />Back to errors</button><h1>Settings</h1></header>
      <section>
        <h2>When OnlyErrors opens</h2>
        <div className="card">
          <div className="setting">
            <span>Profile</span>
            <Menu
              label="Profile" width={260} value={draft.profile ?? ""} onChange={(profile) => change({ profile: profile || null })}
              options={[{ value: "", label: "First one found" }, ...profiles.map((p) => ({ value: p.name, label: p.name }))]}
              filter={profiles.length > 8 ? "Find a profile" : undefined}
            />
          </div>
          <div className="setting">
            <span>Region</span>
            <Menu
              label="Region" width={300} value={draft.region ?? ""} onChange={(region) => change({ region: region || null })}
              options={[{ value: "", label: "The profile's own region" }, ...regionOptions(draft.region)]} filter="Find a region"
            />
          </div>
        </div>
      </section>
      <section>
        <h2>Detection rules</h2>
        <p className="muted">A log event is an error when any rule matches. Case is ignored. Events logged as info, debug or warning are left out unless they contain a traceback or a Lambda timeout. Saved queries keep the rules they were saved with.</p>
        <RulesEditor rules={draft.rules} onChange={(rules) => change({ rules })} />
      </section>
      <section>
        <h2>Updates</h2>
        <div className="card">
          <label className="setting">
            <span>Tell me when a new version is on GitHub</span>
            <input type="checkbox" role="switch" className="switch" checked={draft.checkUpdates} onChange={(e) => change({ checkUpdates: e.target.checked })} />
          </label>
        </div>
      </section>
      <footer className="save-bar">
        <button className="primary" disabled={!dirty} onClick={() => void save()}>Save settings</button>
        <button className="quiet" onClick={async () => change({ rules: await api.defaultRules() })}>Restore default rules</button>
        {status && <span className={status.bad ? "bad-text" : "muted"} role="status">{status.text}</span>}
      </footer>
    </main>
  );
}
