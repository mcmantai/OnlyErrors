import { expect, test } from "vitest";
import { clampWidth } from "./components/Divider";
import { fingerprint, foundIn, groupEvents, ignoredBy, keepOf, ago, nearby, sameSearch, seconds, span, mergeEvents, resolveRange, sortEvents, toCsv, withoutRepeats } from "./lib";
import type { ErrorEvent } from "./types";

const event = (over: Partial<ErrorEvent>): ErrorEvent => ({
  id: "1", timestampMs: 0, severity: "error", errorType: null, summary: "boom", accountId: null,
  region: "us-east-1", logGroup: "/aws/lambda/pay", logStream: "s", raw: "boom", stackTrace: null,
  json: null, requestId: null, lambdaFunction: "pay", fingerprint: "", ...over,
});

test("sorts by a column, newest first on ties", () => {
  const events = [
    event({ id: "a", timestampMs: 1, severity: "error" }),
    event({ id: "b", timestampMs: 2, logGroup: "/z" }),
    event({ id: "c", timestampMs: 3, severity: "error" }),
  ];
  expect(sortEvents(events, { key: "timestampMs", descending: true }).map((e) => e.id)).toEqual(["c", "b", "a"]);
  expect(sortEvents(events, { key: "logGroup", descending: true }).map((e) => e.id)).toEqual(["b", "c", "a"]);
});

test("overlapping pages do not repeat events", () => {
  expect(mergeEvents([event({ id: "a" })], [event({ id: "a" }), event({ id: "b" })])).toHaveLength(2);
});

test("CSV quotes text and disarms formulas", () => {
  const row = toCsv([event({ summary: '=HYPERLINK("x")', raw: "a,b\nc" })]).split("\r\n")[1];
  expect(row).toContain(`"'=HYPERLINK(""x"")"`);
  expect(row).toContain('"a,b\nc"');
});

test("relative ranges end now", () => {
  expect(resolveRange({ kind: "relative", minutes: 1 }, 100_000)).toEqual({ startMs: 40_000, endMs: 100_000 });
});

const print = (over: Partial<ErrorEvent>) => fingerprint(event(over));

test("repeats of one error share a fingerprint", () => {
  for (const [a, b] of [
    ["Order 1841 not found", "Order 99 not found"],
    ["No user 8f5070b0-1111-4222-8333-abcdefabcdef", "No user 11111111-1111-4222-8333-abcdefabcdef"],
    ["bad token 9f86d081884c7d65", "bad token 2c26b46b68ffc68f"],
    ["took 30.03 seconds at 10:22:01", "took 2 seconds at 09:01:59"],
    ["cannot email ann@example.com", "cannot email bob.b@example.org"],
  ]) expect(print({ summary: a })).toBe(print({ summary: b }));
});

test("different errors stay apart", () => {
  const base = print({ summary: "KeyError: 'Item'" });
  expect(print({ summary: "KeyError: 'Name'" })).not.toBe(base);
  expect(print({ summary: "KeyError: 'Item'", logGroup: "/aws/lambda/other" })).not.toBe(base);
  expect(print({ summary: "connection defaced" })).not.toBe(print({ summary: "connection effaced" }));
  const at = (line: string) => print({ stackTrace: `TypeError: x\n    at ${line}` });
  expect(at("save (/app/a.js:10:2)")).toBe(at("save (/app/a.js:14:9)"));
  expect(at("save (/app/a.js:10:2)")).not.toBe(at("load (/app/a.js:10:2)"));
});

test("groups hold every event, newest first, and sort by count", () => {
  const events = [
    event({ id: "a", timestampMs: 1, fingerprint: "x" }),
    event({ id: "b", timestampMs: 3, fingerprint: "x" }),
    event({ id: "c", timestampMs: 5, fingerprint: "y" }),
    event({ id: "d", timestampMs: 2, fingerprint: "z" }),
  ];
  const keys = (key: "count" | "timestampMs", descending: boolean) => groupEvents(events, { key, descending }).map((g) => g.key);
  expect(keys("timestampMs", true)).toEqual(["y", "x", "z"]);
  expect(keys("count", true)).toEqual(["x", "y", "z"]);
  expect(keys("count", false)).toEqual(["y", "z", "x"]);
  expect(groupEvents(events, { key: "count", descending: true })[0].events.map((e) => e.id)).toEqual(["b", "a"]);
});

test("a long request is shortened around its error", () => {
  const line = (i: number) => ({ id: String(i), timestampMs: i, raw: "", text: "", json: null, severity: null, current: i === 50 });
  const shown = nearby(Array.from({ length: 100 }, (_, i) => line(i))).map((l) => Number(l.id));
  expect([shown[0], shown[1], shown.at(-2), shown.at(-1), shown.length]).toEqual([0, 42, 58, 99, 19]);
  expect(nearby([line(1), line(50)])).toHaveLength(2);
});

test("durations", () => {
  expect([412.4, 30_010, 125_000].map(seconds)).toEqual(["412 ms", "30.0 s", "2 min 5 s"]);
});

test("the panel and the results both stay usable", () => {
  expect(clampWidth(50, 1000)).toBe(50);
  expect(clampWidth(99, 1000)).toBe(65);
  expect(clampWidth(1, 1000)).toBe(34);
});

test("a span names its day once", () => {
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 4, 5).getTime();
  expect(span(at(18, 21), at(18, 23))).toBe("12-18 21:04:05 to 23:04:05");
  expect(span(at(17, 21), at(18, 2))).toBe("12-17 21:04:05 to 12-18 02:04:05");
});

test("times are shown in one short unit", () => {
  const now = new Date(2026, 11, 18, 12).getTime();
  const before = (minutes: number) => ago(now - minutes * 60_000, now);
  expect([0.5, 2, 59, 60, 1439, 1440, 4320].map(before)).toEqual(["now", "2 min", "59 min", "1 hr", "23 hr", "1 day", "3 days"]);
  expect(before(60 * 24 * 20)).toBe("Nov 28");
});

test("a saved query counts as changed only when its search differs", () => {
  const query = { region: "us-east-1", logGroups: ["a", "b"], range: { kind: "relative", minutes: 60 } as const, search: "" };
  expect(sameSearch(query, { ...query, logGroups: ["b", "a"] })).toBe(true);
  expect(sameSearch(query, { ...query, search: "x" })).toBe(false);
  expect(sameSearch(query, { ...query, logGroups: ["a"] })).toBe(false);
  expect(sameSearch(query, { ...query, range: { kind: "relative", minutes: 15 } })).toBe(false);
});

test("a row says where a hidden match is", () => {
  const e = event({ errorType: "KeyError", summary: "KeyError: 'id'", stackTrace: "File \"orders.py\"", raw: "KeyError: 'id' orders.py abc-123" });
  expect(foundIn(e, "keyerror")).toBeNull();
  expect(foundIn(e, "orders")).toBe("stack trace");
  expect(foundIn(e, "abc-123")).toBe("raw event");
  expect(foundIn(e, "")).toBeNull();
});

test("Lambda's summary is left out only when the failure itself is listed", () => {
  const timeout = event({ id: "a", requestId: "r1", severity: "timeout", raw: "2026-01-01T00:00:00Z r1 Task timed out after 3.00 seconds" });
  const summary = event({ id: "b", requestId: "r1", severity: "timeout", raw: "REPORT RequestId: r1\tDuration: 3000 ms\tStatus: timeout" });
  const handled = event({ id: "c", requestId: "r1", raw: "ERROR retrying" });
  const crash = event({ id: "d", requestId: "r2", raw: "RequestId: r2 Error: Runtime exited" });
  const failed = event({ id: "e", requestId: "r2", raw: '{"type":"platform.report","record":{"requestId":"r2","status":"error"}}' });
  const ids = (events: ErrorEvent[]) => withoutRepeats(events).map((e) => e.id);
  expect(ids([summary, timeout, failed, crash])).toEqual(["a", "d"]);
  expect(ids([summary, handled])).toEqual(["b", "c"]);
  expect(ids([failed])).toEqual(["e"]);
  expect(ids([failed, { ...crash, logGroup: "/other" }])).toEqual(["e", "d"]);
});

test("the leave-out list ignores capitals, blank entries and those switched off", () => {
  const text = (text: string, enabled = true) => ({ kind: "text" as const, text, enabled });
  expect(ignoredBy("ERROR Order 12 Not Found", [text(""), text("  "), text("order", false), text("not found ")])).toBe("not found ");
  expect(ignoredBy("ERROR boom", [text(""), text(" ")])).toBeNull();
  expect(keepOf([{ kind: "info", text: "", enabled: true }, { kind: "metric", text: "", enabled: false }])).toEqual({ info: false, warning: true, negated: true, metric: true });
});
