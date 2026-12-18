import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useRpc, type WorkspaceRef } from "@getpaseo/plugin/client";
import { liveWorkspaces } from "../../shared/live-workspaces";
import { createKeyedStore, useKeyed } from "../keyed-store";
import type { TerminalIndex } from "../terminal-index";

export type BrowserLookup = (hostId: string, verify?: string[]) => Promise<ReadonlySet<string> | null>;

const EMPTY: ReadonlySet<string> = new Set();

/** Only membership changes affect workspace placement. Terminal order, page titles
 * and browser refreshes never invalidate the sidebar. */
function createActivityIndex() {
  const store = createKeyedStore<ReadonlySet<string>>();
  let terminals: TerminalIndex = new Map();
  let browsers: ReadonlySet<string> = EMPTY;
  function publish() {
    const next = new Set(terminals.keys());
    for (const key of browsers) next.add(key);
    const prior = store.get("active") ?? EMPTY;
    if (prior.size === next.size && [...next].every(key => prior.has(key))) return;
    store.setMap(new Map([["active", next]]));
  }
  return {
    store,
    onTerminals(index: TerminalIndex) { terminals = index; publish(); },
    onBrowsers(keys: ReadonlySet<string>) { browsers = keys; publish(); },
  };
}

export function useWorkspaceActivityIndex() {
  const index = useMemo(createActivityIndex, []);
  const rpc = useRpc(liveWorkspaces);
  const latest = useRef(rpc);
  latest.current = rpc;
  const lookup: BrowserLookup = useCallback(async (hostId, verify) => {
    try {
      const { workspaceIds } = await latest.current({ hostId, verify });
      return workspaceIds && new Set(workspaceIds);
    } catch {
      return null;
    }
  }, []);
  const active = useKeyed(index.store, "active") ?? EMPTY;
  return { active, lookup, onTerminals: index.onTerminals, onBrowsers: index.onBrowsers };
}

/** Browser lifetime outlasts its panel. Refresh one local snapshot off the click path.
 * Remote hosts are checked on demand, only when reviewing an archive. */
export const LiveWorkspaceBridge = memo(function LiveWorkspaceBridge({ enabled, ownHost, refs, openPanels, lookup, onBrowsers }: {
  enabled: boolean;
  ownHost: string | null;
  refs: ReadonlyMap<string, WorkspaceRef>;
  openPanels: ReadonlySet<string>;
  lookup: BrowserLookup;
  onBrowsers(keys: ReadonlySet<string>): void;
}) {
  const latest = useRef(refs);
  latest.current = refs;
  useEffect(() => {
    onBrowsers(EMPTY);
  }, [ownHost, onBrowsers]);
  useEffect(() => {
    if (!enabled || !ownHost) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh(hostId: string) {
      const ids = await lookup(hostId);
      if (stopped) return;
      if (ids) {
        const keys = new Set<string>();
        if (ids.size) for (const ref of latest.current.values()) {
          if (ref.hostId === hostId && ids.has(ref.id)) keys.add(ref.key);
        }
        onBrowsers(keys);
      }
      if (ids?.size || openPanels.size) timer = setTimeout(() => void refresh(hostId), 60_000);
    }
    timer = setTimeout(() => void refresh(ownHost), 800);
    return () => { stopped = true; clearTimeout(timer); };
  }, [enabled, ownHost, openPanels, lookup, onBrowsers]);
  return null;
});
