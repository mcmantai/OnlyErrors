import { useState } from "react";
import { api } from "../api";
import { useMachines, type Loaded } from "../context";
import { errorText, plural, nearby, offset, seconds } from "../lib";
import type { ErrorEvent, MachineStep, RequestLine, RequestLogs } from "../types";
import { Copy } from "./Copy";
import { Icon } from "./Icon";

function Failed({ error, retry }: { error: string; retry: () => void }) {
  return <div className="context-note"><p>{error}</p><button className="quiet" onClick={retry}>Try again</button></div>;
}

function Step({ step }: { step: MachineStep }) {
  const names = (list: string[], none: string) => (list.length ? list.join(" or ") : none);
  return (
    <div className="machine-step">
      <p className="muted">Runs this function in the {step.name} step{step.parent && `, inside ${step.parent}`}</p>
      <ol className="steps">
        <li>{names(step.before, "Start")}</li>
        <li className="on" aria-current="step">{step.name}</li>
        <li>{names(step.after, "End")}</li>
      </ol>
      {step.onFailure.length > 0 && <p className="muted">If this step fails, it goes to {names(step.onFailure, "")}</p>}
    </div>
  );
}

export function StateMachines({ profile, event }: { profile: string; event: ErrorEvent }) {
  const { value, error, retry } = useMachines(profile, event.region);
  const [openError, setOpenError] = useState<string | null>(null);
  const own = value?.machines
    .map((m) => ({ ...m, steps: m.steps.filter((s) => s.function === event.lambdaFunction) }))
    .filter((m) => m.steps.length > 0);
  const open = (arn: string) => api.openStateMachine(arn).then(() => setOpenError(null), (e) => setOpenError(errorText(e)));
  return (
    <section className="context">
      <h3>State machine</h3>
      {error ? <Failed error={error} retry={retry} />
        : !own ? <p className="muted" role="status">Checking state machines…</p>
        : own.length === 0 ? <p className="muted">{value!.unchecked ? "Didn't find a state machine that uses this function." : "No state machine in this region uses this function."}</p>
        : own.map((machine) => (
          <div key={machine.arn} className="machine">
            <header><strong>{machine.name}</strong><button className="quiet" onClick={() => void open(machine.arn)}>Open in AWS</button></header>
            {machine.steps.map((step) => <Step key={`${step.parent} ${step.name}`} step={step} />)}
          </div>
        ))}
      {openError && <p className="bad-text" role="alert">{openError}</p>}
      {value && value.unchecked > 0 && <p className="muted context-more">{plural(value.unchecked, "state machine")} couldn't be fully checked.</p>}
    </section>
  );
}

const LONG = 400;

/** `brief` shows one line of a message whose stack trace is already on screen. */
function LogLine({ line, at, brief }: { line: RequestLine; at: number; brief: boolean }) {
  const limit = brief ? 1 : 6;
  const [open, setOpen] = useState(false);
  const long = line.json !== null || line.text.length > LONG || line.text.split("\n").length > limit;
  const short = line.text.split("\n").slice(0, limit).join("\n").slice(0, LONG);
  const cut = short.length < line.text.length;
  return (
    <li className={`${line.severity ? "bad" : ""} ${line.current ? "here" : ""}`} aria-current={line.current || undefined}>
      <span className="offset">{offset(line.timestampMs - at)}</span>
      <div>
        {open ? line.json ?? line.text : cut ? `${short}…` : short}
        {long && <button className="quiet" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button>}
      </div>
    </li>
  );
}

interface RequestProps {
  logs: Loaded<RequestLogs>;
  event: ErrorEvent;
  open: boolean;
  onOpen: (open: boolean) => void;
}

export function Request({ logs, event, open, onOpen }: RequestProps) {
  const [all, setAll] = useState(false);
  const { value, error, retry } = logs;
  const shown = value && (all ? value.lines : nearby(value.lines));
  const errors = value?.lines.filter((l) => l.severity).length ?? 0;
  const report = value?.report;
  const ran = report?.durationMs != null &&
    `${report.status === "timeout" ? "It timed out after" : report.status === "error" ? "It failed after" : "It ran for"} ${seconds(report.durationMs)}`;
  const memory = report?.memoryUsedMb != null && report.memorySizeMb != null &&
    ` and used ${report.memoryUsedMb} of ${report.memorySizeMb} MB of memory`;
  return (
    <section className="context">
      <header>
        <button className="fold" aria-expanded={open} onClick={() => onOpen(!open)}><Icon name="chevron" /><h3>This request</h3></button>
        {value && <Copy text={value.lines.map((l) => `${new Date(l.timestampMs).toISOString()} ${l.raw}`).join("\n")} label="Copy request" />}
      </header>
      {error ? <Failed error={error} retry={retry} /> : !value || !shown ? <p className="muted" role="status">Loading the surrounding logs…</p> : (
        <>
          <p className="muted">
            {plural(errors, "error")} in {plural(value.lines.length, "line")}.{" "}
            {ran ? `${ran}${memory || ""}.` : "Its end isn't in the logs yet."}
            {!value.foundStart && " Its start wasn't found, so earlier lines may belong to another request."}
          </p>
          {open && <ol className="log">{shown.map((line) => <LogLine key={line.id} line={line} at={value.lines[0].timestampMs} brief={line.current && event.stackTrace !== null} />)}</ol>}
          {open && value.lines.length > shown.length && <button className="quiet" onClick={() => setAll(true)}>Show all {value.lines.length.toLocaleString()} lines</button>}
        </>
      )}
    </section>
  );
}
