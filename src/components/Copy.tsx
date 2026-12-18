import { useEffect, useState } from "react";
import { Icon } from "./Icon";

export function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = () => navigator.clipboard.writeText(text).then(() => setState("done"), () => setState("failed"));
  return (
    <button type="button" className="quiet" onClick={copy} aria-live="polite">
      <Icon name={state === "done" ? "check" : "copy"} />
      {state === "done" ? "Copied" : state === "failed" ? "Couldn't copy" : label}
    </button>
  );
}
