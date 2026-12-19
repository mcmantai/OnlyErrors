import { useState } from "react";
import { api } from "../api";
import { QueryEditor } from "../components/QueryEditor";
import { Icon } from "../components/Icon";
import { describeRange, errorText, plural } from "../lib";
import type { Rule, SavedQuery } from "../types";

interface Props {
  queries: SavedQuery[];
  onOpen: (query: SavedQuery) => void;
  onChange: () => Promise<unknown>;
  onEdit: (before: SavedQuery, after: SavedQuery) => Promise<void>;
  profile: string;
  rules: Rule[];
  onExplore: () => void;
}

export function Saved({ queries, onOpen, onChange, onEdit, profile, rules, onExplore }: Props) {
  const [confirming, setConfirming] = useState<number | null>(null);
  const [editing, setEditing] = useState<SavedQuery | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (id: number) => {
    try {
      await api.deleteQuery(id);
      await onChange();
      setConfirming(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <main className="page">
      <header><button className="quiet back" onClick={onExplore}><Icon name="chevron" />Back to errors</button><h1>Saved queries</h1></header>
      {error && <div className="notice bad" role="alert"><p>{error}</p></div>}
      {queries.length === 0 ? (
        <div className="empty">
          <h2>Nothing saved yet</h2>
          <p>Choose log groups, then pick Save this query from the bookmark menu.</p>
        </div>
      ) : (
        <ul className="card saved">
          {queries.map((q) => (
            <li key={q.id}>
              <div>
                <h2>{q.name}</h2>
                <p className="muted">
                  {q.region}, {describeRange(q.range).toLowerCase()}, {plural(q.rules.filter((r) => r.enabled).length, "rule")}
                  {q.search && <>, containing <span className="mono">{q.search}</span></>}
                </p>
                <p className="groups" title={q.logGroups.join("\n")}>{q.logGroups.join(", ")}</p>
              </div>
              <div className="actions">
                {confirming === q.id ? (
                  <><button className="quiet" onClick={() => setConfirming(null)}>Keep</button><button className="danger" onClick={() => void remove(q.id!)}>Delete query</button></>
                ) : (
                  <><button className="quiet" onClick={() => setConfirming(q.id)}>Delete</button><button className="quiet" onClick={() => setEditing(q)}>Edit</button><button onClick={() => onOpen(q)}>Run</button></>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <QueryEditor
          query={editing} taken={queries.filter((q) => q.id !== editing.id).map((q) => q.name)} profile={profile} rules={rules}
          onSave={(after) => onEdit(editing, after)} onClose={() => setEditing(null)}
        />
      )}
    </main>
  );
}
