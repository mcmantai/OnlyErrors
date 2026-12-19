import { api } from "./api";

const loading = new Map<string, ReturnType<typeof api.logGroups>>();

/** Lists log groups. Asking again while the same list is loading shares the one request. */
export function loadLogGroups(profile: string, region: string, pattern?: string) {
  const key = JSON.stringify([profile, region, pattern]);
  let list = loading.get(key);
  if (!list) {
    list = api.logGroups(profile, region, pattern).finally(() => loading.delete(key));
    loading.set(key, list);
  }
  return list;
}
