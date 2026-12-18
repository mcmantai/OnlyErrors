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
}

export interface SearchStep {
  events: Omit<ErrorEvent, "accountId" | "fingerprint">[];
  token: string | null;
}

/** A log group that still has some of the time range left to search. */
export interface Pending {
  logGroup: string;
  token: string | null;
}
