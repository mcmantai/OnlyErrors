import type { MatchKind, Rule, Severity } from "../types";
import { Icon } from "./Icon";
import { Menu } from "./Menu";

const KINDS = [
  { value: "contains", label: "Contains" },
  { value: "word", label: "Whole word" },
  { value: "regex", label: "Regular expression" },
];
const SEVERITIES = [
  { value: "error", label: "Error" },
  { value: "timeout", label: "Timeout" },
  { value: "fatal", label: "Fatal" },
];

export function RulesEditor({ rules, onChange }: { rules: Rule[]; onChange: (rules: Rule[]) => void }) {
  const edit = (index: number, change: Partial<Rule>) => onChange(rules.map((r, i) => (i === index ? { ...r, ...change } : r)));
  return (
    <div className="card">
      {rules.map((rule, i) => (
        <div className={rule.enabled ? "rule" : "rule off"} key={i}>
          <input type="checkbox" className="switch" role="switch" checked={rule.enabled} onChange={(e) => edit(i, { enabled: e.target.checked })} aria-label={`Use rule ${rule.pattern}`} />
          <input className="pattern" value={rule.pattern} placeholder="Text to look for" spellCheck={false} onChange={(e) => edit(i, { pattern: e.target.value })} aria-label="Pattern" />
          <Menu label="How it matches" options={KINDS} value={rule.kind} onChange={(kind) => edit(i, { kind: kind as MatchKind })} />
          <Menu label="Severity" width={140} options={SEVERITIES} value={rule.severity} onChange={(severity) => edit(i, { severity: severity as Severity })} />
          <button className="quiet square" onClick={() => onChange(rules.filter((_, j) => j !== i))} aria-label={`Remove rule ${rule.pattern}`} title="Remove"><Icon name="close" /></button>
        </div>
      ))}
      <button className="add" onClick={() => onChange([...rules, { pattern: "", kind: "contains", severity: "error", enabled: true }])}><Icon name="plus" />Add rule</button>
    </div>
  );
}
