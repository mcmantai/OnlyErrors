import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { Picklist, type Option } from "./Picklist";

const GAP = 6;
const EDGE = 12;
const TALLEST = 400;

interface Props {
  label: string;
  options: Option[];
  value: string;
  onChange: (value: string) => void;
  /** What the button shows. Defaults to the chosen option's label. */
  children?: ReactNode;
  className?: string;
  width?: number;
  filter?: string;
  /** For menus of actions, which have no current choice to tick. */
  action?: boolean;
  /** Shows only the children, with the label as a tooltip. */
  iconOnly?: boolean;
}

/** A dropdown that always stays inside the window, unlike a native select. */
export function Menu({ label, options, value, onChange, children, className = "select", width = 220, filter, action, iconOnly }: Props) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const open = () => {
    const box = trigger.current!.getBoundingClientRect();
    const wide = Math.max(width, box.width);
    const below = window.innerHeight - box.bottom - GAP - EDGE;
    const above = box.top - GAP - EDGE;
    const up = below < 220 && above > below;
    setPlace({
      width: wide,
      left: Math.max(EDGE, Math.min(box.left, window.innerWidth - wide - EDGE)),
      maxHeight: Math.min(TALLEST, up ? above : below),
      ...(up ? { bottom: window.innerHeight - box.top + GAP } : { top: box.bottom + GAP }),
    });
  };
  const close = () => {
    setPlace(null);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!place) return;
    const dismiss = () => setPlace(null);
    window.addEventListener("resize", dismiss);
    return () => window.removeEventListener("resize", dismiss);
  }, [place]);

  const current = options.find((o) => o.value === value)?.label ?? value;
  return (
    <>
      <button
        type="button" ref={trigger} className={className} aria-haspopup="listbox" aria-expanded={place !== null}
        title={iconOnly ? label : undefined} aria-label={action ? label : `${label}: ${current}`} onClick={open}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); open(); } }}
      >
        {children ?? <span className="value">{current}</span>}
        {!iconOnly && <Icon name="chevron" />}
      </button>
      {place && createPortal(
        <>
          <div className="scrim" onMouseDown={close} />
          <div className="menu" style={place}>
            <Picklist
              label={label} options={options} selected={action ? undefined : value} filter={filter} onClose={close}
              onPick={(picked) => { close(); onChange(picked); }}
            />
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
