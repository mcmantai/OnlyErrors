import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type {
  Keep, LeaveOut, LinesRequest, LogGroups, Machines, Profile, Pending, QueryRequest, RequestLogs, Rule, SavedQuery, SearchStep, Settings, Verdict,
} from "./types";

/** True in a plain browser during development, where demo data stands in for AWS. */
export const isDemo = import.meta.env.DEV && !isTauri();

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (import.meta.env.DEV && isDemo) {
    const { demo } = await import("./dev/demo");
    return demo(command, args) as Promise<T>;
  }
  return invoke<T>(command, args);
}

export const api = {
  profiles: () => call<Profile[]>("list_profiles"),
  logGroups: (profile: string, region: string, pattern?: string) =>
    call<LogGroups>("list_log_groups", { profile, region, pattern }),
  search: ({ logGroups: _, ...request }: QueryRequest, { logGroup, startMs, endMs, token }: Pending) =>
    call<SearchStep>("search", { request: { ...request, logGroup, startMs, endMs, token } }),
  requestLogs: (request: LinesRequest) => call<RequestLogs>("request_logs", { request }),
  stateMachines: (profile: string, region: string) => call<Machines>("state_machines", { profile, region }),
  openStateMachine: (arn: string) => call<void>("open_state_machine", { arn }),
  needsFullDownload: (rules: Rule[]) => call<boolean>("needs_full_download", { rules }),
  checkLine: (line: string, rules: Rule[], keep: Keep) => call<Verdict>("check_line", { line, rules, keep }),
  settings: () => call<Settings>("get_settings"),
  saveSettings: (settings: Settings) => call<void>("save_settings", { settings }),
  defaultRules: () => call<Rule[]>("default_rules"),
  standardLeaveOut: () => call<LeaveOut[]>("standard_leave_out"),
  savedQueries: () => call<SavedQuery[]>("list_saved_queries"),
  saveQuery: (query: SavedQuery) => call<void>("save_query", { query }),
  deleteQuery: (id: number) => call<void>("delete_saved_query", { id }),
  checkForUpdate: () => call<string | null>("check_for_update"),
  /** Restarts the app when it works, so it only ever returns by failing. */
  installUpdate: (onProgress: (percent: number) => void) => {
    if (import.meta.env.DEV && isDemo) return call<void>("install_update", { onProgress });
    const progress = new Channel<number>();
    progress.onmessage = onProgress;
    return call<void>("install_update", { progress });
  },
  openDownloads: () => call<void>("open_downloads"),
  exportFile: (name: string, contents: string) => call<boolean>("export_file", { name, contents }),
};
