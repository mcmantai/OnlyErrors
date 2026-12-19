import { describeRange, PRESETS, resolveRange, toInputTime } from "../lib";
import type { TimeRange } from "../types";
import { Icon } from "./Icon";
import { Menu } from "./Menu";

interface Props {
  range: TimeRange;
  onChange: (range: TimeRange) => void;
  className?: string;
}

export function RangePicker({ range, onChange, className = "segment time" }: Props) {
  return (
    <Menu
      label="Time range" className={className} width={200}
      options={[...PRESETS.map((p) => ({ value: String(p.minutes), label: p.label })), { value: "custom", label: "Custom range" }]}
      value={range.kind === "relative" ? String(range.minutes) : "custom"}
      onChange={(value) => onChange(value === "custom" ? { kind: "absolute", ...resolveRange(range) } : { kind: "relative", minutes: Number(value) })}
    >
      <Icon name="clock" /><span className="value">{range.kind === "relative" ? describeRange(range) : "Custom range"}</span>
    </Menu>
  );
}

/** The start and end fields, shown under the search bar for a custom range. */
export function CustomRange({ range, onChange }: Props) {
  if (range.kind !== "absolute") return null;
  const edit = (key: "startMs" | "endMs", value: string) => {
    const ms = new Date(value).getTime();
    if (!Number.isNaN(ms)) onChange({ ...range, [key]: ms });
  };
  return (
    <div className="custom-range">
      <label>From <input className="field" type="datetime-local" value={toInputTime(range.startMs)} onChange={(e) => edit("startMs", e.target.value)} /></label>
      <label>to <input className="field" type="datetime-local" value={toInputTime(range.endMs)} onChange={(e) => edit("endMs", e.target.value)} /></label>
    </div>
  );
}
