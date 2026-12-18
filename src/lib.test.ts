import { expect, test } from "vitest";
import { fingerprint, groupEvents, mergeEvents, resolveRange, sortEvents, toCsv } from "./lib";
import type { ErrorEvent } from "./types";

const event = (over: Partial<ErrorEvent>): ErrorEvent => ({
  id: "1", timestampMs: 0, severity: "error", errorType: null, summary: "boom", accountId: null,
  region: "us-east-1", logGroup: "/aws/lambda/pay", logStream: "s", raw: "boom", stackTrace: null,
  json: null, requestId: null, lambdaFunction: "pay", fingerprint: "", ...over,
});

test("sorts by a column, newest first on ties", () => {
  const events = [
    event({ id: "a", timestampMs: 1, severity: "error" }),
    event({ id: "b", timestampMs: 2, severity: "fatal" }),
    event({ id: "c", timestampMs: 3, severity: "error" }),
  ];
  expect(sortEvents(events, { key: "timestampMs", descending: true }).map((e) => e.id)).toEqual(["c", "b", "a"]);
  expect(sortEvents(events, { key: "severity", descending: true }).map((e) => e.id)).toEqual(["b", "c", "a"]);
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
