import { useState } from "react";
import { api } from "../api";
import { DotGrid } from "../components/DotGrid";
import { Icon } from "../components/Icon";
import { QueryEditor } from "../components/QueryEditor";
import { ruleName } from "../components/RulesEditor";
import { describeRange, errorText } from "../lib";
import { regionName } from "../regions";
import type { Rule, SavedQuery } from "../types";

interface Props {
  queries: SavedQuery[];
  /** The query in use on the errors screen, shown first. */
  current: number | null;
  onOpen: (query: SavedQuery) => void;
  onChange: () => Promise<unknown>;
  onEdit: (before: SavedQuery, after: SavedQuery) => Promise<void>;
  profile: string;
  rules: Rule[];
  onBack: () => void;
}

export function Saved({ queries, current, onOpen, onChange, onEdit, profile, rules, onBack }: Props) {
  const [picked, setPicked] = useState(current);
  const [editing, setEditing] = useState(false);
  const [deleted, setDeleted] = useState<SavedQuery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = queries.find((q) => q.id === picked) ?? queries[0];

  const attempt = async (action: () => Promise<void>) => {
    try {
      await action();
      await onChange();
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const remove = () => attempt(async () => {
    await api.deleteQuery(query.id!);
    const index = queries.indexOf(query);
    setPicked((queries[index + 1] ?? queries[index - 1])?.id ?? null);
    setDeleted(query);
  });
  const putBack = (query: SavedQuery) => attempt(async () => {
    await api.saveQuery(query);
    setPicked(query.id);
    setDeleted(null);
  });

  return (
    <main className="screen">
      <DotGrid />
      <aside>
        <h1>Saved queries</h1>
        <nav aria-label="Saved queries">
          {queries.map((q) => (
            <button key={q.id} className="name" title={q.name} aria-current={q === query ? "true" : undefined} onClick={() => setPicked(q.id)}>{q.name}</button>
          ))}
        </nav>
        <button className="back" onClick={onBack}><Icon name="chevron" />Back to errors</button>
      </aside>
      <div className="screen-body" key={query?.id}>
        <div>
          {error && <div className="notice bad" role="alert"><p>{error}</p></div>}
          {query ? (
            <>
              <div className="query-head">
                <h2>{query.name}</h2>
                <button className="quiet" onClick={() => void remove()}>Delete</button>
                <button onClick={() => setEditing(true)}>Edit</button>
                <button className="primary" onClick={() => onOpen(query)}>Run query</button>
              </div>
              <Facts query={query} rules={rules} />
            </>
          ) : (
            <div className="empty">
              <h2>Save a search you run often</h2>
              <p>Choose log groups on the errors screen, then pick Save this query from the bookmark menu.</p>
            </div>
          )}
        </div>
      </div>
      <p className="saved-note" role="status">
        {deleted && <><span>Deleted "{deleted.name}"</span><button className="link" onClick={() => void putBack(deleted)}>Undo</button></>}
      </p>
      {editing && query && (
        <QueryEditor
          query={query} taken={queries.filter((q) => q !== query).map((q) => q.name)} profile={profile} rules={rules}
          onSave={(after) => onEdit(query, after)} onClose={() => setEditing(false)}
        />
      )}
    </main>
  );
}

/** Everything a saved query will search. */
function Facts({ query, rules }: { query: SavedQuery; rules: Rule[] }) {
  const same = JSON.stringify(query.rules) === JSON.stringify(rules);
  const name = regionName(query.region);
  return (
    <dl className="card facts">
      <div><dt>Log groups</dt><dd className="mono">{query.logGroups.map((g) => <div key={g}>{g}</div>)}</dd></div>
      <div><dt>Region</dt><dd>{name}{name !== query.region && <span className="muted"> {query.region}</span>}</dd></div>
      <div><dt>Time range</dt><dd>{describeRange(query.range)}</dd></div>
      <div><dt>Search text</dt><dd>{query.search ? <span className="mono">{query.search}</span> : <span className="muted">Any error</span>}</dd></div>
      <div><dt>Detection rules</dt><dd>{same ? "Same as Settings" : query.rules.filter((r) => r.enabled).map((r) => ruleName(r.pattern)).join(", ")}</dd></div>
    </dl>
  );
}
