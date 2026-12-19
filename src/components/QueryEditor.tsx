import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { errorText, plural } from "../lib";
import { regionOptions } from "../regions";
import type { Rule, SavedQuery } from "../types";
import { LogGroupPicker } from "./LogGroupPicker";
import { Menu } from "./Menu";
import { CustomRange, RangePicker } from "./RangePicker";

interface Props {
  query: SavedQuery;
  /** Names already used by other saved queries. */
  taken: string[];
  profile: string;
  /** The rules in Settings, offered in place of the ones saved with the query. */
  rules: Rule[];
  onSave: (query: SavedQuery) => Promise<void>;
  onClose: () => void;
}

/** Changes a saved query without running it. */
export function QueryEditor({ query, taken, profile, rules, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(query);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<SavedQuery>) => { setDraft((d) => ({ ...d, ...next })); setError(null); };

  // A native dialog would cover the menus, so the rest of the app is made inert instead.
  useEffect(() => {
    const app = document.getElementById("root")!;
    const before = document.activeElement as HTMLElement | null;
    app.inert = true;
    document.getElementById("edit-name")?.focus();
    return () => { app.inert = false; before?.focus(); };
  }, []);

  const name = draft.name.trim();
  const problem =
    !name ? "Give the query a name."
    : taken.some((t) => t.toLowerCase() === name.toLowerCase()) ? "Another saved query has this name."
    : draft.logGroups.length === 0 ? "Choose at least one log group."
    : draft.range.kind === "absolute" && draft.range.startMs >= draft.range.endMs ? "The start time must be before the end time."
    : null;
  const enabled = draft.rules.filter((r) => r.enabled).length;
  const ownRules = JSON.stringify(draft.rules) !== JSON.stringify(rules);

  const save = async () => {
    if (problem) return setError(problem);
    setSaving(true);
    try {
      await onSave({ ...draft, name });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return createPortal(
    <div className="palette-scrim">
      <form
        className="editor" role="dialog" aria-modal="true" aria-labelledby="edit-title"
        onSubmit={(e) => { e.preventDefault(); void save(); }}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
      >
        <h2 id="edit-title">Edit saved query</h2>
        <label htmlFor="edit-name">Name</label>
        <input id="edit-name" className="field" value={draft.name} onChange={(e) => change({ name: e.target.value })} />
        <span>Region</span>
        <Menu
          label="Region" width={300} value={draft.region} options={regionOptions(draft.region)} filter="Find a region"
          onChange={(region) => { if (region !== draft.region) change({ region, logGroups: [] }); }}
        />
        <span>Log groups</span>
        <LogGroupPicker
          profile={profile} region={draft.region} selected={draft.logGroups} open={picking} setOpen={setPicking}
          onLoaded={() => {}} onChange={(logGroups) => change({ logGroups })}
        />
        <span>Time range</span>
        <RangePicker className="select" range={draft.range} onChange={(range) => change({ range })} />
        {draft.range.kind === "absolute" && <div className="wide"><CustomRange range={draft.range} onChange={(range) => change({ range })} /></div>}
        <label htmlFor="edit-search">Search text</label>
        <input id="edit-search" className="field" value={draft.search} placeholder="Any error" spellCheck={false} onChange={(e) => change({ search: e.target.value })} />
        <span>Detection rules</span>
        <div className="editor-rules">
          <span className="muted">{ownRules ? `${plural(enabled, "rule")}, saved with this query` : `Same as Settings, ${plural(enabled, "rule")}`}</span>
          {ownRules && <button type="button" onClick={() => change({ rules })}>Use my current rules</button>}
        </div>
        <footer>
          {error && <p className="bad-text" role="alert">{error}</p>}
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={saving}>Save changes</button>
        </footer>
      </form>
    </div>,
    document.body,
  );
}
