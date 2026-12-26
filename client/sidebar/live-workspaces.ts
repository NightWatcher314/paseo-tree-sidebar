import { useMemo } from "react";
import { createKeyedStore, useKeyed } from "../keyed-store";
import type { TerminalIndex } from "../terminal-index";

const EMPTY: ReadonlySet<string> = new Set();

/** Only membership changes affect workspace placement. Terminal order never invalidates the sidebar. */
function createActivityIndex() {
  const store = createKeyedStore<ReadonlySet<string>>();
  return {
    store,
    onTerminals(index: TerminalIndex) {
      const next = new Set(index.keys());
      const prior = store.get("active") ?? EMPTY;
      if (prior.size === next.size && [...next].every(key => prior.has(key))) return;
      store.setMap(new Map([["active", next]]));
    },
  };
}

export function useWorkspaceActivityIndex() {
  const index = useMemo(createActivityIndex, []);
  const active = useKeyed(index.store, "active") ?? EMPTY;
  return { active, onTerminals: index.onTerminals };
}
