import type { ErrorEvent, Keep, LeaveOut, RequestLine, SavedQuery, TimeRange } from "./types";

export const PRESETS = [
  { minutes: 15, label: "Last 15 minutes" },
  { minutes: 60, label: "Last 1 hour" },
  { minutes: 180, label: "Last 3 hours" },
  { minutes: 720, label: "Last 12 hours" },
  { minutes: 1440, label: "Last 24 hours" },
  { minutes: 10080, label: "Last 7 days" },
];

export const DEFAULT_RANGE: TimeRange = { kind: "relative", minutes: 60 };
export const MAX_LOG_GROUPS = 50;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** Local time, in a fixed-width form that lines up in a column. */
export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** From one time to another, naming the day once when both are on it. */
export function span(from: number, to: number): string {
  const [start, end] = [formatTime(from).slice(5, 19), formatTime(to).slice(5, 19)];
  return `${start} to ${start.slice(0, 5) === end.slice(0, 5) ? end.slice(6) : end}`;
}

export const shortDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** How long ago, in one short unit. Older than a week, the date says more. */
export function ago(ms: number, now: number): string {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr`;
  const days = Math.floor(minutes / 1440);
  return days <= 7 ? (days === 1 ? "1 day" : `${days} days`) : shortDay(ms);
}

/** The value a datetime-local input expects. */
export const toInputTime = (ms: number) => formatTime(ms).slice(0, 16).replace(" ", "T");

export function resolveRange(range: TimeRange, now = Date.now()) {
  return range.kind === "relative"
    ? { startMs: now - range.minutes * 60_000, endMs: now }
    : { startMs: range.startMs, endMs: range.endMs };
}

export function describeRange(range: TimeRange): string {
  if (range.kind === "absolute") {
    return `${formatTime(range.startMs).slice(0, 16)} to ${formatTime(range.endMs).slice(0, 16)}`;
  }
  return PRESETS.find((p) => p.minutes === range.minutes)?.label ?? `Last ${range.minutes} minutes`;
}

type Search = Pick<SavedQuery, "region" | "logGroups" | "range" | "search">;

/** Whether two searches look for the same thing. The order of log groups doesn't matter. */
export const sameSearch = (a: Search, b: Search) =>
  a.region === b.region && a.search === b.search && JSON.stringify(resolveRange(a.range, 0)) === JSON.stringify(resolveRange(b.range, 0)) &&
  a.range.kind === b.range.kind && [...a.logGroups].sort().join("\n") === [...b.logGroups].sort().join("\n");

export const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/** Shows a shortcut such as "mod+K" the way this system writes it. */
export const keys = (shortcut: string) => (isMac ? shortcut.replace("mod+", "⌘") : shortcut.replace("mod+", "Ctrl+")).replace("Enter", "↩");

export const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

export type SortKey = "timestampMs" | "count" | "logGroup" | "summary";
export interface Sort { key: SortKey; descending: boolean }

export const NEWEST_FIRST: Sort = { key: "timestampMs", descending: true };

/** What a row shows, so sorting by it looks right. */
const shownName = (e: ErrorEvent) => (e.errorType ? `${e.errorType} ${headline(e)}` : headline(e));

export function sortEvents(events: ErrorEvent[], { key, descending }: Sort): ErrorEvent[] {
  const direction = descending ? -1 : 1;
  return [...events].sort((a, b) => {
    const order =
      key === "timestampMs" || key === "count" ? a.timestampMs - b.timestampMs
      : key === "summary" ? shownName(a).localeCompare(shownName(b))
      : a[key].localeCompare(b[key]);
    // Ties always fall back to newest first.
    return order * direction || b.timestampMs - a.timestampMs;
  });
}

/** The summary without a level tag or the type, which is shown as the name. */
export function headline({ summary, errorType }: Pick<ErrorEvent, "summary" | "errorType">): string {
  let text = summary.replace(/^\[?(ERROR|FATAL|CRITICAL)\]?:?\s+/, "");
  if (errorType && text.startsWith(`${errorType}:`)) text = text.slice(errorType.length + 1).trim();
  return text === errorType ? "" : text;
}

/** The form search text is compared in, here and in the backend. */
export const needleOf = (search: string) => search.trim().toLowerCase();

/** The text on the user's leave-out list that this line contains, if any. */
export function ignoredBy(raw: string, list: LeaveOut[]): string | null {
  const line = raw.toLowerCase();
  return list.find(({ kind, text, enabled }) => enabled && kind === "text" && text.trim() && line.includes(text.trim().toLowerCase()))?.text ?? null;
}

/** The kinds of line that are no longer left out, as the backend expects them. */
export function keepOf(list: LeaveOut[]): Keep {
  const keep = (kind: keyof Keep) => !list.some((l) => l.enabled && l.kind === kind);
  return { info: keep("info"), warning: keep("warning"), negated: keep("negated"), metric: keep("metric") };
}

/** The log groups last searched in each account and region, kept on this computer. */
const LAST_GROUPS = "lastGroups";
export function lastGroups(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(LAST_GROUPS) ?? "{}");
  } catch {
    return {};
  }
}
export const rememberGroups = (account: string, groups: string[]) => localStorage.setItem(LAST_GROUPS, JSON.stringify({ ...lastGroups(), [account]: groups }));
export const forgetGroups = () => localStorage.removeItem(LAST_GROUPS);

/** Where a match is, when it isn't in the part of the error a row shows. */
export function foundIn(e: ErrorEvent, needle: string): string | null {
  const has = (text: string | null) => text !== null && text.toLowerCase().includes(needle);
  if (!needle || has(e.errorType) || has(headline(e))) return null;
  return has(e.stackTrace) ? "stack trace" : has(e.json) ? "JSON" : "raw event";
}

/** Blanks out the parts of a message that differ each time the same error happens. */
const generalize = (text: string) =>
  text
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "#")
    .replace(/\b(?=[a-z]*\d)(?=\d*[a-f])[0-9a-f]{8,}\b/gi, "#")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "#")
    .replace(/\d+(?:[.,:]\d+)*/g, "#");

/** The code line that failed: the first "at" line, or Python's last "File" line. */
function failingLine(trace: string | null): string {
  const lines = trace?.split("\n") ?? [];
  return lines.find((l) => /^\s+at /.test(l)) ?? lines.filter((l) => /^\s+File "/.test(l)).at(-1) ?? "";
}

/**
 * Errors with equal fingerprints are shown as one. The failing line is included so
 * that one vague message from two places in the code stays two errors. Its line
 * number is ignored, as that changes with every deploy.
 */
export const fingerprint = (e: Pick<ErrorEvent, "logGroup" | "severity" | "errorType" | "summary" | "stackTrace">) =>
  [e.logGroup, e.severity, e.errorType ?? "", generalize(e.summary), generalize(failingLine(e.stackTrace)).trim()].join("\n");

export interface ErrorGroup {
  key: string;
  /** Newest first. Never empty. */
  events: ErrorEvent[];
}

export function groupEvents(events: ErrorEvent[], sort: Sort): ErrorGroup[] {
  const groups = new Map<string, ErrorGroup>();
  for (const event of sortEvents(events, NEWEST_FIRST)) {
    const group = groups.get(event.fingerprint);
    if (group) group.events.push(event);
    else groups.set(event.fingerprint, { key: event.fingerprint, events: [event] });
  }
  // Insertion order is newest first, and sorting keeps that order for equal counts.
  const all = [...groups.values()];
  if (sort.key === "count") {
    return all.sort((a, b) => (a.events.length - b.events.length) * (sort.descending ? -1 : 1));
  }
  return sortEvents(all.map((g) => g.events[0]), sort).map((e) => groups.get(e.fingerprint)!);
}

export function mergeEvents(current: ErrorEvent[], older: ErrorEvent[]): ErrorEvent[] {
  const seen = new Set(current.map((e) => e.id));
  return [...current, ...older.filter((e) => !seen.has(e.id))];
}

/** The summary Lambda writes when a request ends, and the problem it names. */
function reported({ raw }: ErrorEvent): "timeout" | "error" | null {
  if (!raw.startsWith("REPORT RequestId: ") && !(raw.startsWith("{") && raw.includes('"platform.report"'))) return null;
  const status = /\bstatus"?\s*:\s*"?(timeout|error)\b/i.exec(raw)?.[1].toLowerCase();
  return (status as "timeout" | "error" | undefined) ?? null;
}

/** Leaves out Lambda's end-of-request summary when the failure it repeats is listed too. */
export function withoutRepeats(events: ErrorEvent[]): ErrorEvent[] {
  const key = (e: ErrorEvent, status: string) => `${status} ${e.logGroup} ${e.requestId}`;
  const listed = new Set<string>();
  for (const e of events) {
    if (!e.requestId || reported(e)) continue;
    listed.add(key(e, "error"));
    if (e.raw.includes("Task timed out after")) listed.add(key(e, "timeout"));
  }
  return events.filter((e) => {
    const status = e.requestId && reported(e);
    return !status || !listed.has(key(e, status));
  });
}

/** A duration, in the largest unit that keeps it readable. */
export const seconds = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.floor((ms % 60_000) / 1000)} s`;

export const offset = (ms: number) => (ms === 0 ? "0 ms" : `+${seconds(ms)}`);

const AROUND = 8;

/** The lines closest to the error, with the first and last, when there are many. */
export function nearby(lines: RequestLine[]): RequestLine[] {
  const at = lines.findIndex((l) => l.current);
  return lines.length <= AROUND * 2 + 3 ? lines
    : lines.filter((_, i) => i === 0 || i === lines.length - 1 || Math.abs(i - at) <= AROUND);
}

const CSV_COLUMNS = [
  ["Timestamp", (e: ErrorEvent) => new Date(e.timestampMs).toISOString()],
  ["Severity", (e: ErrorEvent) => e.severity],
  ["Type", (e: ErrorEvent) => e.errorType ?? ""],
  ["Account", (e: ErrorEvent) => e.accountId ?? ""],
  ["Region", (e: ErrorEvent) => e.region],
  ["Log group", (e: ErrorEvent) => e.logGroup],
  ["Log stream", (e: ErrorEvent) => e.logStream],
  ["Request ID", (e: ErrorEvent) => e.requestId ?? ""],
  ["Message", (e: ErrorEvent) => e.summary],
  ["Raw event", (e: ErrorEvent) => e.raw],
] as const;

export function toCsv(events: ErrorEvent[]): string {
  const cell = (value: string) => {
    // Log text starting with = + - or @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return [
    CSV_COLUMNS.map(([name]) => name).join(","),
    ...events.map((e) => CSV_COLUMNS.map(([, read]) => cell(read(e))).join(",")),
  ].join("\r\n");
}

export const errorText = (error: unknown) =>
  typeof error === "string" ? error : error instanceof Error ? error.message : "Something went wrong.";
