import { useEffect, useMemo, useRef } from "react";
import type { Tab } from "../App";
import { ignoredBy, keys, withoutRepeats } from "../lib";
import type { LeaveOut } from "../types";
import { Icon } from "./Icon";

/** Enough to compare searches, without running too many against AWS at once. */
export const MAX_TABS = 8;

const searched = ({ draft, results }: Tab) => results?.request.logGroups ?? draft.logGroups;

/** The user's own name, the saved query's, or the log groups searched. Repeated names are numbered, except the user's own. */
export function tabNames(tabs: Tab[]): Map<number, string> {
  const used = new Map<string, number>();
  return new Map(tabs.map((tab) => {
    if (tab.title) return [tab.id, tab.title];
    const [first, ...rest] = searched(tab);
    const name = tab.draft.saved?.name
      ?? (first ? `${first.split("/").pop() || first}${rest.length ? ` +${rest.length}` : ""}` : "New search");
    const times = (used.get(name) ?? 0) + 1;
    used.set(name, times);
    return [tab.id, times > 1 ? `${name} (${times})` : name];
  }));
}

interface Props {
  tabs: Tab[];
  active: number;
  leaveOut: LeaveOut[];
  onPick: (id: number) => void;
  onClose: (id: number) => void;
  onNew: () => void;
  renaming: number | null;
  onRenaming: (id: number | null) => void;
  /** An empty name goes back to naming the tab after its search. */
  onRename: (id: number, title: string) => void;
}

/** One per search. Hidden until there is more than one. */
export function Tabs({ tabs, active, leaveOut, onPick, onClose, onNew, renaming, onRenaming, onRename }: Props) {
  const names = tabNames(tabs);
  return (
    <nav className="tabs" aria-label="Searches">
      {tabs.map((tab) => <TabItem key={tab.id} tab={tab} name={names.get(tab.id)!} on={tab.id === active} leaveOut={leaveOut} onPick={onPick} onClose={onClose} renaming={tab.id === renaming} onRenaming={onRenaming} onRename={onRename} />)}
      {tabs.length < MAX_TABS && <button className="quiet new-tab" aria-label="New tab" title={`New tab (${keys("mod+T")})`} onClick={onNew}><Icon name="plus" /></button>}
    </nav>
  );
}

function TabItem({ tab, name, on, renaming, leaveOut, onPick, onClose, onRenaming, onRename }: { tab: Tab; name: string; on: boolean; renaming: boolean } & Pick<Props, "leaveOut" | "onPick" | "onClose" | "onRenaming" | "onRename">) {
  const root = useRef<HTMLDivElement>(null);
  const events = tab.results?.events;
  // The same number as "All" above the list.
  const count = useMemo(() => events && withoutRepeats(events.filter((e) => !ignoredBy(e.raw, leaveOut))).length, [events, leaveOut]);
  useEffect(() => { if (on) root.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [on]);
  if (renaming) {
    const finish = (title: string) => {
      // Leaving an automatic name alone keeps it automatic.
      if (title !== name) onRename(tab.id, title);
      onRenaming(null);
    };
    return (
      <div className="tab on">
        <input
          className="tab-rename" aria-label="Tab name" defaultValue={name} placeholder="Name after the search" maxLength={60} spellCheck={false} autoFocus
          onFocus={(e) => e.target.select()} onBlur={(e) => finish(e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            else if (e.key === "Escape") onRenaming(null);
          }}
        />
      </div>
    );
  }
  return (
    <div ref={root} className={on ? "tab on" : "tab"} onAuxClick={(e) => { if (e.button === 1) onClose(tab.id); }}>
      <button className="tab-name" aria-current={on ? "true" : undefined} title={[name, ...searched(tab), "", "Double-click to rename"].join("\n")} onClick={() => onPick(tab.id)} onDoubleClick={() => onRenaming(tab.id)}>
        <span className="value">{name}</span>
        {tab.running ? <i className="spinner" role="img" aria-label="Searching" />
          : tab.error ? <b title="The search couldn't finish">!</b>
          : count !== undefined && <b className={count ? "" : "none"}>{count.toLocaleString()}</b>}
      </button>
      <button className="tab-close" aria-label={`Close ${name}`} title={on ? `Close tab (${keys("mod+W")})` : "Close tab"} onClick={() => onClose(tab.id)}><Icon name="close" /></button>
    </div>
  );
}
