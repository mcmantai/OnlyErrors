import { useEffect, useState } from "react";
import { api } from "./api";
import { errorText } from "./lib";
import type { ErrorEvent, Keep, Machines, RequestLogs, Rule } from "./types";

/** Results are kept in memory for this session only, as log contents are never saved. */
const requests = new Map<string, Promise<RequestLogs>>();
const machines = new Map<string, Promise<Machines>>();
const MAX_REQUESTS = 50;
/** Lambda stops every request after 15 minutes. */
const LONGEST_REQUEST_MS = 15 * 60_000;

function remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const known = cache.get(key);
  if (known) return known;
  const loading = load();
  cache.set(key, loading);
  loading.catch(() => cache.delete(key));
  return loading;
}

export type Loaded<T> = { value: T | null; error: string | null; retry: () => void };

function useLoaded<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string; value: T | null; error: string | null }>({ key, value: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState({ key, value: null, error: null });
    // Waits a moment, so holding an arrow key doesn't load every error it passes.
    const timer = setTimeout(() => {
      remember(cache, key, load).then(
        (value) => current && setState({ key, value, error: null }),
        (e) => current && setState({ key, value: null, error: errorText(e) }),
      );
    }, cache.has(key) ? 0 : 200);
    return () => { current = false; clearTimeout(timer); };
  }, [key, attempt]);
  const fresh = state.key === key;
  return { value: fresh ? state.value : null, error: fresh ? state.error : null, retry: () => setAttempt((n) => n + 1) };
}

export function useRequestLogs(profile: string, event: ErrorEvent, { rules, keep }: { rules: Rule[]; keep: Keep }) {
  const key = `${profile} ${event.region} ${event.id} ${JSON.stringify([keep, rules])}`;
  return useLoaded(requests, key, async () => {
    while (requests.size > MAX_REQUESTS) requests.delete(requests.keys().next().value!);
    const logs = await api.requestLogs({
      profile, region: event.region, logGroup: event.logGroup, logStream: event.logStream, id: event.id, timestampMs: event.timestampMs, rules, keep,
    });
    // It may still be running, so look again the next time it's opened.
    if (!logs.report && Date.now() - event.timestampMs < LONGEST_REQUEST_MS) requests.delete(key);
    return logs;
  });
}

/** One lookup covers every function in the region, so it runs once per session. */
export const useMachines = (profile: string, region: string) =>
  useLoaded(machines, `${profile} ${region}`, () => api.stateMachines(profile, region));
