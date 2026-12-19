import { useEffect, useState, type ReactNode } from "react";
import { useRequestLogs } from "../context";
import { meaning } from "../explain";
import { formatTime, span } from "../lib";
import type { ErrorEvent, QueryRequest } from "../types";
import { Request, StateMachines } from "./Context";
import { Copy } from "./Copy";
import { Icon } from "./Icon";

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** Colours JSON by building text nodes, so log content is never parsed as HTML. */
function Json({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    parts.push(text.slice(last, m.index));
    const value = m[1] ?? m[0];
    const kind = m[1] ? (m[2] ? "key" : "string") : "literal";
    parts.push(<span key={m.index} className={`json-${kind}`}>{value}</span>);
    last = m.index + value.length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

/** Dims file locations so the error and the code lines stand out. */
function Trace({ text }: { text: string }) {
  return text.split("\n").map((line, i) => {
    const kind = /^\s*(at |File ")/.test(line) ? "frame" : /^\S/.test(line) && !line.startsWith("Traceback") ? "cause" : undefined;
    return <span key={i} className={kind}>{line}{"\n"}</span>;
  });
}

function Section({ title, action, open = true, children }: { title: string; action: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-action">{action}</div>
      <details open={open}>
        <summary><Icon name="chevron" /><h3>{title}</h3></summary>
        <pre>{children}</pre>
      </details>
    </section>
  );
}

/** The summary without a level tag or the type, which is already the heading. */
function headline({ summary, errorType }: ErrorEvent): string {
  let text = summary.replace(/^\[?(ERROR|FATAL)\]?:?\s+/, "");
  if (errorType && text.startsWith(`${errorType}:`)) text = text.slice(errorType.length + 1).trim();
  return text === errorType ? "" : text;
}

interface Props {
  /** The search that found the error. */
  request: QueryRequest;
  event: ErrorEvent;
  /** Every occurrence of this error, newest first. */
  events: ErrorEvent[];
  partial: boolean;
  onStep: (by: -1 | 1) => void;
  onClose: () => void;
}

/** The parts that only a Lambda function's logs can give. */
function LambdaContext({ request, event, onRequestId }: { request: QueryRequest; event: ErrorEvent; onRequestId: (id: string | null) => void }) {
  const logs = useRequestLogs(request.profile, event, request.rules);
  // Kept here so it stays open while stepping through occurrences.
  const [open, setOpen] = useState(false);
  const id = logs.value?.requestId ?? null;
  useEffect(() => onRequestId(id), [id, event.id]);
  return <><StateMachines profile={request.profile} event={event} /><Request key={event.id} logs={logs} event={event} open={open} onOpen={setOpen} /></>;
}

export function Detail({ request, event, events, partial, onStep, onClose }: Props) {
  const index = events.indexOf(event);
  const [foundId, setFoundId] = useState<string | null>(null);
  const means = meaning(event);
  const facts: [string, string | null][] = [
    ["Time", formatTime(event.timestampMs)],
    ["Function", event.lambdaFunction],
    ["Request ID", event.requestId ?? foundId],
    ["Log group", event.logGroup],
    ["Log stream", event.logStream],
    ["Region", event.region],
    ["Account", event.accountId],
  ];
  return (
    <aside className="detail" aria-label="Error details">
      <header>
        <span className={`severity ${event.severity}`}>{event.severity}</span>
        <Copy text={event.raw} label="Copy error" />
        <button className="quiet square" onClick={onClose} aria-label="Close details"><Icon name="close" /></button>
      </header>
      {events.length > 1 && (
        <div className="occurrences">
          <p>
            <strong>{events.length.toLocaleString()}{partial && "+"} times</strong>
            <span>{span(events.at(-1)!.timestampMs, events[0].timestampMs)}</span>
          </p>
          <div className="stepper">
            <button className="quiet square newer" disabled={index === 0} onClick={() => onStep(-1)} aria-label="Newer occurrence" title="Newer (←)"><Icon name="chevron" /></button>
            <span className="position" aria-live="polite">{(index + 1).toLocaleString()} of {events.length.toLocaleString()}</span>
            <button className="quiet square older" disabled={index === events.length - 1} onClick={() => onStep(1)} aria-label="Older occurrence" title="Older (→)"><Icon name="chevron" /></button>
          </div>
        </div>
      )}
      <div className="detail-body">
        <h2>{event.errorType ?? headline(event)}</h2>
        {event.errorType && <p className="headline">{headline(event)}</p>}
        {means && <p className="meaning">{means}</p>}
        {event.stackTrace && (
          <Section title="Stack trace" action={<Copy text={event.stackTrace} label="Copy stack trace" />}><Trace text={event.stackTrace} /></Section>
        )}
        {event.lambdaFunction && <LambdaContext request={request} event={event} onRequestId={setFoundId} />}
        {event.json && (
          <Section title="JSON" open={!event.lambdaFunction} action={<Copy text={event.json} label="Copy JSON" />}><Json text={event.json} /></Section>
        )}
        <Section title="Raw event" open={!event.stackTrace && !event.json && !event.lambdaFunction} action={<Copy text={event.raw} label="Copy raw" />}>{event.raw}</Section>
        <section className="section">
          <details open={!event.lambdaFunction}>
            <summary><Icon name="chevron" /><h3>Details</h3></summary>
            <dl>
              {facts.map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
            </dl>
          </details>
        </section>
      </div>
    </aside>
  );
}
