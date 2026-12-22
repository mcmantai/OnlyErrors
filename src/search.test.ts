import { describe, expect, it } from "vitest";
import { atOnce, everything, PER_GROUP, progress, searchAll } from "./search";
import type { Pending, QueryRequest, SearchStep } from "./types";

const HOUR = 3_600_000;
const request = (logGroups: string[], hours: number): QueryRequest => ({
  profile: "p", region: "r", logGroups, startMs: 0, endMs: hours * HOUR, search: "", rules: [], keep: {} as QueryRequest["keep"],
});

/** A log group with an error every `every` ms, read `reach` ms at a time from the newest. */
function fake(reach: number, every: number, tookMs = 500) {
  const calls: Pending[] = [];
  const stats = { calls, busy: 0, most: 0 };
  const step = async (p: Pending): Promise<SearchStep> => {
    calls.push({ ...p });
    stats.most = Math.max(stats.most, ++stats.busy);
    await new Promise((done) => setTimeout(done, 1));
    stats.busy--;
    const end = p.token === null ? p.endMs : Number(p.token);
    const start = Math.max(p.startMs, end - reach + 1);
    const events = [];
    for (let at = Math.floor(end / every) * every; at >= start; at -= every) events.push({ id: `${p.logGroup} ${at}` });
    return { events: events as unknown as SearchStep["events"], token: start > p.startMs ? String(start - 1) : null, missing: false, tookMs };
  };
  return { step, stats };
}

async function collect(pending: Pending[], step: (p: Pending) => Promise<SearchStep>, current = () => true) {
  const ids: string[] = [];
  let left = pending;
  await searchAll(pending, 6, step, current, (_, found, rest) => { ids.push(...found.events.map((e) => e.id)); left = rest; });
  return { ids, left };
}

describe("searchAll", () => {
  it("finds every error once when a slow search is split", async () => {
    const { step, stats } = fake(2 * HOUR, HOUR / 2);
    const { ids, left } = await collect(everything(request(["a"], 168)), step);
    expect(ids).toHaveLength(168 * 2 + 1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(left).toEqual([]);
    expect(stats.most).toBe(6);
  });
  it("reads every millisecond once, newest first", async () => {
    const { step, stats } = fake(1000 * HOUR, HOUR, 100);
    await collect(everything(request(["a"], 168)), step);
    const pieces = stats.calls;
    expect(pieces[0].endMs).toBe(168 * HOUR);
    expect(pieces.at(-1)!.startMs).toBe(0);
    pieces.slice(1).forEach((p, i) => expect(p.endMs).toBe(pieces[i].startMs - 1));
  });
  it("takes bigger pieces when AWS is quick, and smaller ones when it isn't", async () => {
    const length = (p: Pending) => p.endMs - p.startMs;
    const quick = fake(1000 * HOUR, HOUR, 100);
    await collect(everything(request(["a"], 168)), quick.step);
    expect(quick.stats.calls.length).toBeLessThan(60);
    // AWS often answers with one more page that has nothing in it.
    const extra = fake(1000 * HOUR, HOUR, 100);
    await collect(everything(request(["a"], 168)), async (p) => (p.token ? { events: [], token: null, missing: false, tookMs: 100 } : { ...(await extra.step(p)), token: "last" }));
    expect(extra.stats.calls.length).toBeLessThan(60);
    const pieces: Pending[] = [];
    await collect(everything(request(["a"], 168)), async (p) => { pieces.push({ ...p }); return { events: [], token: null, missing: false, tookMs: pieces.length < 20 ? 100 : 9000 }; });
    expect(length(pieces.at(-2)!)).toBeLessThan(Math.max(...pieces.map(length)));
  });
  it("tries many log groups in one go first, and only cuts up the slow ones", async () => {
    const quick = fake(200 * HOUR, HOUR);
    const slow = fake(HOUR, HOUR);
    const { ids, left } = await collect(everything(request(["a", "b", "c", "slow"], 24)), (p) => (p.logGroup === "slow" ? slow : quick).step(p));
    expect(quick.stats.calls).toHaveLength(3);
    expect(slow.stats.calls.length).toBeGreaterThan(1);
    expect(ids).toHaveLength(4 * 25);
    expect(new Set(ids).size).toBe(4 * 25);
    expect(left).toEqual([]);
  });
  it("goes easier on regions with a lower limit", () => expect(atOnce("eu-central-1")).toBeLessThan(atOnce("us-east-1")));
  it("pauses a log group with many errors, and can go on later", async () => {
    const { step } = fake(2 * HOUR, 60_000);
    const first = await collect(everything(request(["a"], 168)), step);
    expect(first.ids.length).toBeGreaterThanOrEqual(PER_GROUP);
    expect(first.left.length).toBeGreaterThan(0);
    const all = new Set(first.ids);
    let left = first.left;
    while (left.length) {
      const more = await collect(left, step);
      more.ids.forEach((id) => all.add(id));
      left = more.left;
    }
    expect(all.size).toBe(168 * 60 + 1);
  });
  it("keeps what is left when stopped", async () => {
    const { step, stats } = fake(HOUR, HOUR);
    const { ids, left } = await collect(everything(request(["a"], 168)), step, () => stats.calls.length < 20);
    const rest = await collect(left, step);
    expect(new Set([...ids, ...rest.ids]).size).toBe(169);
  });
  it("reports a failure", async () => {
    await expect(collect(everything(request(["a"], 1)), () => Promise.reject("denied"))).rejects.toBe("denied");
  });
});

it("measures progress by time", () => {
  const all = request(["a", "b"], 12);
  expect(progress(all, everything(all))).toBeCloseTo(0);
  expect(progress(all, everything(all).filter((p) => p.logGroup === "a"))).toBeCloseTo(0.5);
});
