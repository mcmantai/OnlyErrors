import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, ignoredBy, keepOf } from "../lib";
import type { Settings, Verdict } from "../types";
import { ruleName } from "./RulesEditor";

const LABELS = { error: "Error", timeout: "Timeout", fatal: "Fatal" };
const EXAMPLES = [
  { label: "Error", line: "[ERROR] KeyError: 'Item'" },
  { label: "Timeout", line: "2026-01-01T00:00:00Z Task timed out after 30.03 seconds" },
  { label: "Info", line: "INFO error handler ready" },
  { label: "No error", line: "Finished with no error" },
  { label: "Metric", line: '{"_aws":{"CloudWatchMetrics":[]},"Error":1}' },
];

export type Outcome = { verdict: Verdict; ignored: string | null } | null;

/** Says what a search with these settings would make of a line. */
export function useOutcome(line: string, settings: Settings): { outcome: Outcome; error: string | null } {
  const [state, setState] = useState<{ outcome: Outcome; error: string | null }>({ outcome: null, error: null });
  const { rules, leaveOut } = settings;
  const empty = !line.trim();
  useEffect(() => {
    if (empty) return setState({ outcome: null, error: null });
    let current = true;
    api.checkLine(line, rules.filter((r) => r.pattern.trim()), keepOf(leaveOut)).then(
      (verdict) => current && setState({ outcome: { verdict, ignored: verdict.severity && ignoredBy(line, leaveOut) }, error: null }),
      (e) => current && setState({ outcome: null, error: errorText(e) }),
    );
    return () => { current = false; };
  }, [line, rules, leaveOut, empty]);
  return state;
}

function because({ reason, matched }: Verdict): string {
  switch (reason.kind) {
    case "rule": return `Matched ${(matched.length ? matched : [reason.detail]).map(ruleName).join(", ")}`;
    case "level": return /^\d+$/.test(reason.detail) ? `It was logged at level ${reason.detail}` : `It was logged as ${reason.detail.toUpperCase()}`;
    case "metric": return "It's a CloudWatch metric, not a log message";
    case "negated": return "It says there was no error";
    case "noMatch": return "No rule matches it";
  }
}

/** Shows what a search would make of a pasted line. The line stays on this computer. */
export function LineTester({ line, onLine, outcome, error }: { line: string; onLine: (line: string) => void; outcome: Outcome; error: string | null }) {
  const severity = outcome && !outcome.ignored ? outcome.verdict.severity : null;
  return (
    <>
      <div className="card tester">
        <textarea aria-label="Log line to try" placeholder="Paste a line from your logs" spellCheck={false} value={line} onChange={(e) => onLine(e.target.value)} />
        <p role="status">
          {!line.trim() ? <span className="muted">See whether it counts as an error, and why. It stays on this computer.</span>
            : error ? <span className="bad-text">{error}</span>
            : outcome && <><span className={`tag ${severity ?? ""}`}>{severity ? LABELS[severity] : "Left out"}</span><span className="muted">{outcome.ignored ? `It contains "${outcome.ignored}"` : because(outcome.verdict)}</span></>}
        </p>
      </div>
      <div className="examples">
        <span className="muted">Examples</span>
        {EXAMPLES.map((e) => <button key={e.label} onClick={() => onLine(e.line)}>{e.label}</button>)}
      </div>
    </>
  );
}
