import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./Icon";

export interface Option {
  value: string;
  label: string;
  detail?: string;
  group?: string;
  shortcut?: string;
  /** Can be ticked along with others, where the list allows it. */
  tickable?: boolean;
}

interface Props {
  label: string;
  options: Option[];
  selected?: string;
  onPick: (value: string) => void;
  onClose: () => void;
  /** Placeholder for the filter box. Without one, the list has no filter. */
  filter?: string;
  /** Narrows the options itself instead of matching on their text. */
  search?: (text: string) => Option[];
  onText?: (text: string) => void;
  empty?: ReactNode;
  /** With onTick, Tab or the checkbox ticks an option and the list stays open. */
  ticked?: string[];
  onTick?: (value: string) => void;
  footer?: ReactNode;
}

export const matches = (option: Option, text: string) => {
  const haystack = `${option.group ?? ""} ${option.label} ${option.detail ?? ""}`.toLowerCase();
  return text.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
};

/** A keyboard-driven list, shared by the dropdowns and the command palette. */
export function Picklist({ label, options, selected, onPick, onClose, filter, search, onText, empty, ticked = [], onTick, footer }: Props) {
  const [text, setText] = useState("");
  const shown = search ? search(text) : options.filter((o) => matches(o, text));
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === selected)));
  const list = useRef<HTMLUListElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  const reveal = (index: number) => list.current?.querySelector(`[id="${id}-${index}"]`)?.scrollIntoView({ block: "nearest" });
  useEffect(() => {
    root.current?.focus();
    root.current?.querySelector("input")?.focus();
    reveal(active);
    // Only when it opens.
  }, []);

  const move = (index: number) => {
    const next = (index + shown.length) % shown.length;
    setActive(next);
    reveal(next);
  };
  const tick = (value: string) => {
    onTick?.(value);
    // Typing again replaces the filter, ready for the next one.
    root.current?.querySelector("input")?.select();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown" && shown.length) move(active + 1);
    else if (e.key === "ArrowUp" && shown.length) move(active - 1);
    else if (e.key === "Enter" && shown[active]) onPick(shown[active].value);
    else if (e.key === "Tab" && onTick) {
      if (shown[active]?.tickable) tick(shown[active].value);
    } else if (e.key === "Tab") onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="picklist" ref={root} tabIndex={-1} onKeyDown={onKeyDown} aria-activedescendant={shown[active] && `${id}-${active}`}>
      {filter && (
        <input
          type="search" role="combobox" aria-expanded aria-controls={id} aria-activedescendant={shown[active] && `${id}-${active}`}
          aria-label={filter} placeholder={filter} value={text} spellCheck={false}
          onChange={(e) => { setText(e.target.value); onText?.(e.target.value); setActive(0); list.current?.scrollTo(0, 0); }}
        />
      )}
      <ul role="listbox" id={id} aria-label={label} aria-multiselectable={onTick && true} ref={list} onMouseDown={(e) => e.preventDefault()}>
        {shown.map((o, i) => (
          <li key={o.value} role="presentation">
            {o.group && o.group !== shown[i - 1]?.group && <div className="group">{o.group}</div>}
            <div
              role="option" id={`${id}-${i}`} aria-selected={o.value === selected || ticked.includes(o.value)} className={i === active ? "option active" : "option"}
              onMouseMove={() => i !== active && setActive(i)} onClick={() => (o.tickable && ticked.length > 0 ? tick(o.value) : onPick(o.value))}
            >
              {onTick && o.tickable && (
                <span className={ticked.includes(o.value) ? "box on" : "box"} onClick={(e) => { e.stopPropagation(); tick(o.value); }}>
                  {ticked.includes(o.value) && <Icon name="check" />}
                </span>
              )}
              <span className="option-label">{o.label}</span>
              {o.detail && <span className="option-detail">{o.detail}</span>}
              {o.shortcut && <kbd>{o.shortcut}</kbd>}
              {selected !== undefined && <span className="tick">{o.value === selected && <Icon name="check" />}</span>}
            </div>
          </li>
        ))}
        {shown.length === 0 && <li className="option-none">{empty ?? "No matches"}</li>}
      </ul>
      {footer && <footer onMouseDown={(e) => e.preventDefault()}>{footer}</footer>}
    </div>
  );
}
