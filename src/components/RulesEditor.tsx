import { useState } from "react";
import type { MatchKind, Rule, Severity } from "../types";
import { Icon } from "./Icon";
import { Menu } from "./Menu";

const KINDS = [
  { value: "contains", label: "Anywhere in the line" },
  { value: "word", label: "Whole word" },
  { value: "regex", label: "Regular expression" },
];
const SEVERITIES = [
  { value: "error", label: "Error" },
  { value: "timeout", label: "Timeout" },
  { value: "fatal", label: "Fatal" },
];
const GROUPS: { severity: Severity; title: string }[] = [
  { severity: "error", title: "Errors" },
  { severity: "timeout", title: "Timeouts" },
  { severity: "fatal", title: "Fatal" },
];

/** Plain names for standard rules that are hard to read. */
const NAMES: Record<string, string> = { '\\bstatus"?\\s*:\\s*"?timeout': "Lambda timeout status" };
export const ruleName = (pattern: string) => NAMES[pattern] ?? (pattern.trim() || "New rule");

/** The ERROR and FATAL rules also go by the level a line was logged at. */
const LEVELS: Record<string, string> = { error: "Whole word, or level 50", fatal: "Whole word, CRITICAL, panic or level 60" };
const howItMatches = ({ pattern, kind }: Rule) =>
  (kind === "word" && LEVELS[pattern.toLowerCase()]) || KINDS.find((k) => k.value === kind)!.label;

interface Props {
  rules: Rule[];
  /** Patterns that match the line being tried. */
  matched: string[];
  onChange: (rules: Rule[]) => void;
  onDelete: (index: number) => void;
}

/** One line per rule, grouped by what it finds. A rule opens to show how it matches. */
export function RulesEditor({ rules, matched, onChange, onDelete }: Props) {
  const [open, setOpen] = useState<number | null>(null);
  const edit = (index: number, change: Partial<Rule>) => onChange(rules.map((r, i) => (i === index ? { ...r, ...change } : r)));

  const row = (rule: Rule, i: number) => {
    const name = ruleName(rule.pattern);
    const blank = !rule.pattern.trim();
    const hit = rule.enabled && matched.includes(rule.pattern);
    return (
      <div key={i}>
        <div className={`rule${rule.enabled ? "" : " off"}${hit ? " hit" : ""}`}>
          <input type="checkbox" className="switch" role="switch" checked={rule.enabled} onChange={(e) => edit(i, { enabled: e.target.checked })} aria-label={`Use rule ${name}`} />
          <button className="rule-name" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
            <span className="value">{name}</span>
            <small>{howItMatches(rule)}</small>
            <Icon name="chevron" />
          </button>
        </div>
        {open === i && (
          <div className="rule-edit">
            <label htmlFor="rule-pattern">Look for</label>
            <input id="rule-pattern" className="field mono" value={rule.pattern} placeholder="Text to look for" spellCheck={false} autoFocus={blank} onChange={(e) => edit(i, { pattern: e.target.value })} />
            <span>Match</span>
            <Menu label="Match" options={KINDS} value={rule.kind} onChange={(kind) => edit(i, { kind: kind as MatchKind })} />
            <span>Show as</span>
            <Menu label="Show as" options={SEVERITIES} value={rule.severity} onChange={(severity) => edit(i, { severity: severity as Severity })} />
            <div className="rule-foot">
              <button className="danger" onClick={() => { setOpen(null); onDelete(i); }}>Delete rule</button>
              {blank && <span className="muted">Type something to look for, or this rule won't be kept.</span>}
            </div>
          </div>
        )}
      </div>
    );
  };

  return GROUPS.map(({ severity, title }) => (
    <div className={`rule-group ${severity}`} key={severity}>
      <h3><i />{title}</h3>
      <div className="card">
        {rules.map((rule, i) => rule.severity === severity && row(rule, i))}
        <button className="add" aria-label={`Add rule to ${title}`} onClick={() => { setOpen(rules.length); onChange([...rules, { pattern: "", kind: "contains", severity, enabled: true }]); }}><Icon name="plus" />Add rule</button>
      </div>
    </div>
  ));
}
