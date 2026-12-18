import { useRef, useState } from "react";
import { MAX_LOG_GROUPS, plural } from "../lib";
import { matches, Picklist, type Option } from "./Picklist";

export interface Command extends Option {
  run: () => void;
  /** Left out until something is typed, so the opening list stays short. */
  hidden?: boolean;
  /** Set on log groups, which can be ticked and searched together. */
  logGroup?: string;
}

interface Props {
  commands: Command[];
  onClose: () => void;
  onSearch: (logGroups: string[]) => void;
}

const MOST = 60;

export function Palette({ commands, onClose, onSearch }: Props) {
  const before = useRef(document.activeElement as HTMLElement | null);
  const [ticked, setTicked] = useState<string[]>([]);
  const full = ticked.length >= MAX_LOG_GROUPS;

  const close = () => {
    onClose();
    before.current?.focus();
  };
  const searchTicked = () => {
    close();
    onSearch(commands.flatMap((c) => (c.logGroup && ticked.includes(c.value) ? c.logGroup : [])));
  };
  const toggle = (value: string) => {
    if (ticked.includes(value)) setTicked(ticked.filter((t) => t !== value));
    else if (!full) setTicked([...ticked, value]);
  };
  const search = (text: string): Command[] => {
    if (text.trim()) return commands.filter((c) => matches(c, text.trim())).slice(0, MOST);
    // With the filter cleared, show what has been ticked so far.
    const chosen = commands.filter((c) => ticked.includes(c.value)).map((c) => ({ ...c, group: "Selected" }));
    return [...chosen, ...commands.filter((c) => !c.hidden)];
  };

  return (
    <div className="palette-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Commands">
        <Picklist
          label="Commands" options={commands} filter="Type a command, log group or region" search={search}
          empty="No commands match" onClose={close} ticked={ticked} onTick={toggle}
          onPick={(value) => {
            const command = commands.find((c) => c.value === value);
            if (ticked.length > 0 && (command?.logGroup || value === "run")) return searchTicked();
            close();
            command?.run();
          }}
          footer={ticked.length > 0 ? (
            <>
              <span>{plural(ticked.length, "log group")} selected{full && ", the most you can search at once"}</span>
              <button onClick={() => setTicked([])}>Clear</button>
              <button className="primary" onClick={searchTicked}>Search {ticked.length === 1 ? "it" : `all ${ticked.length}`}<kbd>↩</kbd></button>
            </>
          ) : <span>Type a log group name, then press <kbd>Tab</kbd> to select several</span>}
        />
      </div>
    </div>
  );
}
