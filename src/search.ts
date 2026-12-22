import type { Pending, QueryRequest, SearchStep } from "./types";

/** How many calls to make at once. The app also limits how many it starts each second. */
export const atOnce = (region: string) => (region === "us-east-1" ? 18 : 6);
/** A log group with this many errors waits for "Load older errors" before going on. */
export const PER_GROUP = 1000;
const MINUTE = 60_000;
const SMALLEST_PIECE_MS = 10 * MINUTE;
/** With more log groups than this, each is first tried in one go, as most are quick. */
const FEW_GROUPS = 3;

/** The whole time range of every log group. */
export const everything = ({ logGroups, startMs, endMs }: QueryRequest): Pending[] =>
  logGroups.map((logGroup) => ({ logGroup, startMs, endMs, token: null }));

/** How much of the search is finished, from 0 to 1. */
export function progress({ logGroups, startMs, endMs }: QueryRequest, pending: Pending[]): number {
  const left = pending.reduce((sum, p) => sum + p.endMs - p.startMs, 0);
  return 1 - left / (logGroups.length * (endMs - startMs));
}

/**
 * How much time the next piece should cover, after one that took this long. Even a tiny piece takes AWS about a second,
 * so they grow until reading more is what takes the time.
 */
function resize(size: number, piece: Pending, tookMs: number): number {
  const length = piece.endMs - piece.startMs;
  if (tookMs > 8000) return Math.max(SMALLEST_PIECE_MS, Math.min(size, length / 2));
  if (piece.token || tookMs > 3000) return size;
  // Several pieces of one size finish together, so each only grows its own.
  return Math.max(size, length * (tookMs < 500 ? 4 : 2));
}

/**
 * Searches each log group in pieces of time, newest first and several at once. The
 * pieces grow or shrink with how quickly AWS gets through them.
 */
export function searchAll(
  pending: Pending[],
  parallel: number,
  step: (piece: Pending) => Promise<SearchStep>,
  /** False once the search was stopped or replaced. */
  current: () => boolean,
  onStep: (piece: Pending, found: SearchStep, left: Pending[]) => void,
): Promise<void> {
  const queue = pending.map((p) => ({ ...p }));
  const active = new Set<Pending>();
  const groups = new Set(pending.map((p) => p.logGroup));
  const sizes = new Map([...groups].map((g) => [g, groups.size > FEW_GROUPS ? Infinity : SMALLEST_PIECE_MS]));
  const seen = new Set<string>();
  const perGroup = new Map<string, number>();

  /** Takes the newest piece of a log group that is due, leaving the rest in the queue. */
  const take = (): Pending | null => {
    const index = queue.findIndex((p) => (perGroup.get(p.logGroup) ?? 0) < PER_GROUP);
    if (index < 0) return null;
    const [whole] = queue.splice(index, 1);
    const size = Math.floor(sizes.get(whole.logGroup)!);
    // AWS includes both ends, and can only continue the exact range a token came from.
    if (whole.token || whole.endMs - whole.startMs < size * 1.5) return whole;
    const startMs = whole.endMs - size;
    queue.push({ ...whole, endMs: startMs - 1 });
    return { ...whole, startMs };
  };

  const work = async (piece: Pending) => {
    let found = 0;
    let tookMs = 0;
    do {
      const result = await step(piece);
      if (!current()) return;
      tookMs += result.tookMs;
      // A piece that is started again finds the same errors again.
      const events = result.events.filter((e) => !seen.has(e.id));
      events.forEach((e) => seen.add(e.id));
      found += events.length;
      perGroup.set(piece.logGroup, (perGroup.get(piece.logGroup) ?? 0) + events.length);

      const whole = sizes.get(piece.logGroup) === Infinity && !piece.token;
      if (whole && result.token && found < PER_GROUP) {
        // Too slow to do in one go, so it starts over in pieces.
        sizes.set(piece.logGroup, SMALLEST_PIECE_MS);
        active.delete(piece);
        queue.push(piece);
      } else {
        piece.token = result.token;
        if (!whole) sizes.set(piece.logGroup, resize(sizes.get(piece.logGroup)!, piece, tookMs));
        if (!piece.token) active.delete(piece);
      }
      onStep(piece, { ...result, events }, [...active, ...queue].map((p) => ({ ...p })));
    } while (active.has(piece) && found < PER_GROUP);
  };

  let busy = 0;
  return new Promise((resolve, reject) => {
    const start = () => {
      while (current() && busy < parallel) {
        const piece = take();
        if (!piece) break;
        active.add(piece);
        busy++;
        work(piece).then(() => { busy--; start(); }, reject);
      }
      if (busy === 0) resolve();
    };
    start();
  });
}
