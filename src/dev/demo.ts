// Stand-in backend for `npm run dev` in a browser. Never part of a release build.
import type { ErrorEvent, LeaveOut, QueryRequest, Rule, SavedQuery, SearchStep, Settings } from "../types";

const rule = (pattern: string, kind: Rule["kind"], severity: Rule["severity"]): Rule => ({ pattern, kind, severity, enabled: true });
const rules = [
  rule("ERROR", "word", "error"), rule("FATAL", "word", "fatal"), rule("Exception", "contains", "error"),
  rule("Traceback", "contains", "error"), rule("Task timed out", "contains", "timeout"),
  rule("Unhandled", "contains", "error"), rule("Error:", "contains", "error"),
  rule('\\bstatus"?\\s*:\\s*"?timeout', "regex", "timeout"),
];
const standardLeaveOut = (): LeaveOut[] => (["info", "warning", "negated", "metric"] as const).map((kind) => ({ kind, text: "", enabled: true }));
let settings: Settings = { profile: "staging", region: "us-east-1", rules, checkUpdates: true, minutes: 60, reopen: true, leaveOut: standardLeaveOut() };
let saved: SavedQuery[] = [
  { id: 1, name: "Lambda timeouts", region: "us-east-1", logGroups: ["/aws/lambda/checkout-api", "/aws/lambda/invoice-export"], range: { kind: "relative", minutes: 1440 }, search: "timed out", rules },
];
saved.push(
  { ...saved[0], id: 2, name: "Checkout failures", logGroups: ["/aws/lambda/checkout-api"], search: "", range: { kind: "relative", minutes: 60 } },
  { ...saved[0], id: 3, name: "Invoice export errors for the monthly finance report", region: "eu-west-1", search: "", rules: rules.slice(0, 3) },
);
const groups = ["/aws/lambda/checkout-api", "/aws/lambda/crm-sync", "/aws/lambda/image-resize", "/aws/lambda/invoice-export", "/aws/lambda/session-cleanup", "/ecs/web-frontend", "/aws/apigateway/public"];

const id = (n: number) => `${(0xa1b2c300 + n).toString(16)}-4f1e-4a77-9c21-5d0e8b7a1c44`;
type Sample = Pick<ErrorEvent, "severity" | "errorType" | "summary" | "raw" | "stackTrace" | "json"> & { group: string };
const keyError = `Traceback (most recent call last):\n  File "/var/task/handler.py", line 48, in lambda_handler\n    order = load_order(event["detail"]["order_id"])\n  File "/var/task/orders.py", line 112, in load_order\n    return table.get_item(Key={"pk": order_id})["Item"]\nKeyError: 'Item'`;
const typeErrorJson = JSON.stringify({
  errorType: "TypeError", errorMessage: "Cannot read properties of undefined (reading 'lineItems')",
  stack: ["TypeError: Cannot read properties of undefined (reading 'lineItems')", "    at buildInvoice (/var/task/src/invoice.js:87:31)", "    at Runtime.handler (/var/task/index.js:22:18)"],
  attempt: 2, retryable: false, customer: null,
}, null, 2);
const samples: Sample[] = [
  { group: groups[0], severity: "error", errorType: "KeyError", summary: "[ERROR] KeyError: 'Item'", raw: `[ERROR] KeyError: 'Item'\n${keyError}`, stackTrace: keyError, json: null },
  { group: groups[3], severity: "error", errorType: "TypeError", summary: "TypeError: Cannot read properties of undefined (reading 'lineItems')", raw: typeErrorJson.replace(/\s*\n\s*/g, ""), stackTrace: (JSON.parse(typeErrorJson).stack as string[]).join("\n"), json: typeErrorJson },
  { group: groups[3], severity: "timeout", errorType: "Task timed out", summary: "Task timed out after 30.03 seconds", raw: "2026-12-17T18:04:11.201Z Task timed out after 30.03 seconds", stackTrace: null, json: null },
  { group: groups[5], severity: "fatal", errorType: null, summary: "FATAL password authentication failed for user \"web\"", raw: "FATAL password authentication failed for user \"web\"", stackTrace: null, json: null },
  { group: groups[1], severity: "error", errorType: "SalesforceExpiredSession", summary: "requests.exceptions.HTTPError: 401 Client Error: Unauthorized for url: https://example.my.salesforce.com/services/data/v61.0/sobjects/Account/describe", raw: "ERROR requests.exceptions.HTTPError: 401 Client Error: Unauthorized", stackTrace: null, json: null },
];

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const MINUTE = 60_000;

/** Errors sit at fixed times, so a split range finds the same ones. Long ranges take many steps. */
function step(request: Omit<QueryRequest, "logGroups"> & { logGroup: string; token: string | null }): SearchStep {
  const span = request.endMs - request.startMs;
  const end = request.token ? Number(request.token) : request.endMs;
  const start = Math.max(request.startMs, end - (span <= 61 * MINUTE ? 20 : 480) * MINUTE + 1);
  const lambdaFunction = request.logGroup.startsWith("/aws/lambda/") ? request.logGroup.slice(12) : null;
  const recent = Date.now() - 60 * MINUTE;
  const events = samples.filter((s) => s.group === request.logGroup).flatMap(({ group: logGroup, ...sample }, i) => {
    const times: number[] = [];
    // Every 5 minutes in the last hour, and every 2 hours before that.
    for (let slot = Math.floor(end / (5 * MINUTE)); slot * 5 * MINUTE >= start - 5 * MINUTE; slot--) {
      const at = slot * 5 * MINUTE + (i * 70 + 11) * 1000;
      if (at >= start && at <= end && (at >= recent || slot % 24 === 0)) times.push(at);
    }
    return times.map((timestampMs) => {
      const n = groups.indexOf(logGroup) * 50 + Math.floor(timestampMs / (5 * MINUTE)) % 50_000 + i;
      return {
        ...sample, summary: sample.summary.replace("30.03", `30.0${n % 10}`), id: `${logGroup} ${timestampMs}-${i}`, timestampMs,
        region: request.region, logGroup, logStream: lambdaFunction ? `2026/12/17/[$LATEST]${id(n).replaceAll("-", "")}` : "web/app/7c1e",
        requestId: lambdaFunction ? id(n) : null, lambdaFunction,
      };
    });
  });
  return {
    events: events.filter((e) => e.raw.toLowerCase().includes(request.search.toLowerCase())),
    token: start > request.startMs ? String(start - 1) : null,
    missing: false,
    tookMs: 700,
  };
}

export async function demo(command: string, args: Record<string, any>): Promise<unknown> {
  await wait(command === "search" ? 700 : 120);
  switch (command) {
    case "list_profiles": return [{ name: "default", region: "us-west-2" }, { name: "staging", region: "us-east-1" }];
    case "list_log_groups":
      // Acts like an account with too many log groups to list at once.
      if (localStorage.getItem("demoMany")) return { names: args.pattern ? groups.filter((g) => g.includes(args.pattern)) : groups.slice(0, 3), accountId: "123456789012", truncated: !args.pattern };
      return { names: groups.filter((g) => g.includes(args.pattern ?? "")), accountId: "123456789012", truncated: false };
    case "request_logs": {
      await wait(400);
      const { id: current, timestampMs, logGroup } = args.request;
      const own = samples.filter((s) => s.group === logGroup);
      const { raw, severity } = own[Number(/-(\d+)$/.exec(current)?.[1] ?? 0) % own.length];
      const many = logGroup.includes("invoice") ? 24 : 1;
      const line = (at: number, text: string, more = {}) => ({ id: `${current} ${at}`, timestampMs: timestampMs - 131 + at, raw: text, text, json: null, severity: null, current: false, ...more });
      return {
        requestId: id(7), foundStart: !logGroup.includes("crm"),
        report: logGroup.includes("crm") ? null : { durationMs: severity === "timeout" ? 30010 : 412.4, memoryUsedMb: 118, memorySizeMb: 256, status: severity === "timeout" ? "timeout" : null },
        lines: [
          line(0, "Request started"), ...Array.from({ length: many }, (_, i) => line(20 + i, `Loading order ${1800 + i}`)),
          line(96, "Updating the order", { json: JSON.stringify({ Message: "Updating the order", Service: "Orders", Level: "INFO", Line: 142 }, null, 2) }), line(131, raw, { severity, current: true }), line(132, "Order update error", { severity: "error" }),
          line(140, "Skipping this order"), line(412, "Request ended"),
        ],
      };
    }
    case "state_machines":
      await wait(900);
      if (localStorage.getItem("demoStates") === "denied") throw '"staging" isn\'t allowed to do this. It needs states:ListStateMachines and states:DescribeStateMachine.';
      return {
        unchecked: 1,
        machines: [{
          name: "order-sync", arn: "arn:aws:states:us-east-1:123456789012:stateMachine:order-sync",
          steps: [{ name: "UpdateOrder", function: "checkout-api", parent: null, before: ["LoadOrders"], after: ["NotifyResult"], onFailure: ["AlertTeam"] }],
        }],
      };
    case "open_state_machine": console.info("open", args.arn); return;
    case "needs_full_download": return args.rules.some((r: Rule) => r.enabled && r.kind === "regex" && /[()[\]^$]/.test(r.pattern));
    case "search":
      if (args.request.search === "fail") throw 'The sign-in for "staging" has expired. If it uses SSO, run: aws sso login --profile staging';
      // Acts like a log group that was deleted after being chosen.
      if (args.request.logGroup === localStorage.getItem("demoGone")) return { events: [], token: null, missing: true, tookMs: 100 };
      return step(args.request);
    // A rough version of the real check, which is in Rust.
    case "check_line": {
      if (!args.rules.some((r: Rule) => r.enabled)) throw "Turn on at least one detection rule.";
      const line: string = args.line;
      const safe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const found = args.rules.filter((r: Rule) => r.enabled)
        .find((r: Rule) => new RegExp(r.kind === "regex" ? r.pattern : r.kind === "word" ? `\\b${safe(r.pattern)}\\b` : safe(r.pattern), "i").test(line));
      const level = /\b(INFO|DEBUG|WARN)\b/.exec(line)?.[1];
      const none = { severity: null, matched: [] };
      if (!args.keep.metric && /CloudWatchMetrics/.test(line)) return { ...none, reason: { kind: "metric" } };
      if (!args.keep.negated && /\b(0 errors|no error)\b/i.test(line)) return { ...none, reason: { kind: "negated" } };
      if (!found) return { ...none, reason: { kind: "noMatch" } };
      return level && !(level === "WARN" ? args.keep.warning : args.keep.info) ? { ...none, reason: { kind: "level", detail: level } } : { severity: found.severity, matched: [found.pattern], reason: { kind: "rule", detail: found.pattern } };
    }
    case "get_settings": return structuredClone(settings);
    case "save_settings":
      if (args.settings.rules.some((r: Rule) => r.enabled && !r.pattern.trim())) throw "A detection rule has an empty pattern.";
      if (!args.settings.rules.some((r: Rule) => r.enabled)) throw "Turn on at least one detection rule.";
      settings = args.settings; return;
    case "standard_leave_out": return standardLeaveOut();
    case "default_rules": return structuredClone(rules);
    case "list_saved_queries": return structuredClone(saved);
    case "save_query": {
      const query = { ...args.query, id: args.query.id ?? Date.now() };
      saved = [...saved.filter((q) => q.id !== query.id), query];
      return;
    }
    case "delete_saved_query": saved = saved.filter((q) => q.id !== args.id); return;
    case "check_for_update": {
      // Set to "" for no update, or "offline" for a failed check.
      const found = localStorage.getItem("demoUpdate") ?? "9.9.9";
      if (found === "offline") throw "offline";
      return found || null;
    }
    case "install_update":
      for (let percent = 5; percent <= 100; percent += 5) {
        await new Promise((done) => setTimeout(done, 100));
        (args.onProgress as (percent: number) => void)(percent);
      }
      throw "Couldn't install the update, so nothing was changed. Download it from GitHub instead. (demo data)";
    case "open_downloads": console.info("open downloads"); return;
    case "export_file": console.info(args.name, args.contents.length); return true;
  }
  throw `No demo for ${command}`;
}
