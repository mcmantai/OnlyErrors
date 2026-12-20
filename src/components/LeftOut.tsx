import type { LeaveOut } from "../types";
import { Icon } from "./Icon";
import type { Outcome } from "./LineTester";

const KINDS = {
  info: { name: "Logged as info or debug", example: "INFO error handler ready" },
  warning: { name: "Logged as a warning", example: "WARN Error: could not save" },
  negated: { name: "Says nothing went wrong", example: "Finished with no error" },
  metric: { name: "CloudWatch metrics", example: '{"_aws":{"CloudWatchMetrics":…' },
};

export const leaveOutName = ({ kind, text }: LeaveOut) => (kind === "text" ? text : KINDS[kind].name);

/** Which entry left the tried line out. */
function isReason({ kind, text }: LeaveOut, outcome: Outcome): boolean {
  if (!outcome) return false;
  if (outcome.verdict.severity) return kind === "text" && outcome.ignored === text;
  const { reason } = outcome.verdict;
  if (reason.kind !== "level") return kind === reason.kind;
  return kind === (/^warn/i.test(reason.detail) || /^4\d$/.test(reason.detail) ? "warning" : "info");
}

interface Props {
  list: LeaveOut[];
  outcome: Outcome;
  onChange: (list: LeaveOut[]) => void;
  onDelete: (index: number) => void;
}

/** What isn't shown even when a rule matches it. */
export function LeftOut({ list, outcome, onChange, onDelete }: Props) {
  const edit = (index: number, change: Partial<LeaveOut>) => onChange(list.map((l, i) => (i === index ? { ...l, ...change } : l)));
  return (
    <div className="card">
      {list.map((entry, i) => {
        const name = leaveOutName(entry) || "this text";
        return (
          <div className={`out${entry.enabled ? "" : " off"}${entry.enabled && isReason(entry, outcome) ? " hit" : ""}`} key={i}>
            <input type="checkbox" className="switch" role="switch" checked={entry.enabled} aria-label={`Leave out: ${name}`} onChange={(e) => edit(i, { enabled: e.target.checked })} />
            {entry.kind === "text" ? (
              <div className="own">
                <label htmlFor={`leave-out-${i}`}>Contains</label>
                <input id={`leave-out-${i}`} className="field mono" value={entry.text} placeholder="Text of an error you don't need to see" spellCheck={false} autoFocus={!entry.text} onChange={(e) => edit(i, { text: e.target.value })} />
              </div>
            ) : <div><span>{name}</span><code>{KINDS[entry.kind].example}</code></div>}
            <button className="quiet square" aria-label={`Remove: ${name}`} title="Remove" onClick={() => onDelete(i)}><Icon name="close" /></button>
          </div>
        );
      })}
      <button className="add" onClick={() => onChange([...list, { kind: "text", text: "", enabled: true }])}><Icon name="plus" />Leave out more</button>
    </div>
  );
}
