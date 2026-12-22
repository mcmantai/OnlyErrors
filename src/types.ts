export type Severity = "error" | "timeout" | "fatal";
export type MatchKind = "contains" | "word" | "regex";

export interface Profile {
  name: string;
  region: string | null;
}

export interface Rule {
  pattern: string;
  kind: MatchKind;
  severity: Severity;
  enabled: boolean;
}

export type TimeRange =
  | { kind: "relative"; minutes: number }
  | { kind: "absolute"; startMs: number; endMs: number };

export interface Settings {
  profile: string | null;
  region: string | null;
  rules: Rule[];
  checkUpdates: boolean;
  /** How far back the time range reaches when the app opens. */
  minutes: number;
  /** Start with the log groups that were searched last. */
  reopen: boolean;
  /** What isn't shown even when a rule matches it. */
  leaveOut: LeaveOut[];
}

export interface LeaveOut {
  kind: "info" | "warning" | "negated" | "metric" | "text";
  /** What to look for, when the kind is "text". */
  text: string;
  enabled: boolean;
}

/** Kinds of line that are wanted, though they are normally left out. */
export type Keep = Record<Exclude<LeaveOut["kind"], "text">, boolean>;

/** What the rules make of one log line, and why. */
export interface Verdict {
  severity: Severity | null;
  reason: { kind: "rule" | "level"; detail: string } | { kind: "metric" | "negated" | "noMatch" };
  /** Patterns of every rule that matched, the most severe first. */
  matched: string[];
}

export interface SavedQuery {
  id: number | null;
  name: string;
  region: string;
  logGroups: string[];
  range: TimeRange;
  search: string;
  rules: Rule[];
}

export interface LogGroups {
  names: string[];
  accountId: string | null;
  /** There are more than AWS was asked to list. */
  truncated: boolean;
}

export interface ErrorEvent {
  id: string;
  timestampMs: number;
  severity: Severity;
  errorType: string | null;
  summary: string;
  accountId: string | null;
  region: string;
  logGroup: string;
  logStream: string;
  raw: string;
  stackTrace: string | null;
  json: string | null;
  requestId: string | null;
  lambdaFunction: string | null;
  /** The same for repeats of one error. See `fingerprint` in lib.ts. */
  fingerprint: string;
}

export interface QueryRequest {
  profile: string;
  region: string;
  logGroups: string[];
  startMs: number;
  endMs: number;
  search: string;
  rules: Rule[];
  keep: Keep;
}

export interface SearchStep {
  events: Omit<ErrorEvent, "accountId" | "fingerprint">[];
  token: string | null;
  /** The log group no longer exists. */
  missing: boolean;
  /** How long AWS took to answer. */
  tookMs: number;
}

export interface RequestLine {
  id: string;
  timestampMs: number;
  raw: string;
  /** The message without its timestamp and request ID, or a JSON line's message. */
  text: string;
  /** All of a JSON line, when `text` is only its message. */
  json: string | null;
  severity: Severity | null;
  /** The error the lines were loaded for. */
  current: boolean;
}

/** Every log line of one Lambda request, oldest first. */
export interface RequestLogs {
  requestId: string | null;
  lines: RequestLine[];
  report: { durationMs: number | null; memoryUsedMb: number | null; memorySizeMb: number | null; status: string | null } | null;
  foundStart: boolean;
}

export interface LinesRequest {
  profile: string;
  region: string;
  logGroup: string;
  logStream: string;
  id: string;
  timestampMs: number;
  rules: Rule[];
  keep: Keep;
}

export interface MachineStep {
  name: string;
  function: string;
  /** The Map or Parallel step this one is inside. */
  parent: string | null;
  before: string[];
  after: string[];
  onFailure: string[];
}

export interface Machines {
  machines: { name: string; arn: string; steps: MachineStep[] }[];
  unchecked: number;
}

/** Part of a log group's time range that still has to be searched. */
export interface Pending {
  logGroup: string;
  startMs: number;
  endMs: number;
  /** Where the last step stopped. */
  token: string | null;
}
