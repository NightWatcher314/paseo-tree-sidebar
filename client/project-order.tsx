// Hand-set order of hosts, projects and sessions, as saved by the daemon.
import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { getProjectOrder, pruneNodeOrders, setHostOrder, setNodeOrder, setProjectOrder, type NodeOrders } from "../shared/project-order";
import type { HiddenProject } from "../shared/project-rpc";
import { sidebarText } from "./sidebar-strings";

export const PROJECT_ORDER_KEY = ["projectOrder", 2] as const;
const KEY = PROJECT_ORDER_KEY;
const NONE: readonly string[] = [];
const NO_NODES: NodeOrders = {};
const NO_HIDDEN: readonly HiddenProject[] = [];

export interface Saved {
  order: readonly string[];
  nodes: NodeOrders;
  /** Projects hidden from Tree Sidebar, by host and id. Absent from older servers. */
  hiddenProjects?: readonly HiddenProject[];
  /** Host server ids in manual order. Absent from older servers. */
  hosts?: readonly string[];
}

export interface ProjectOrder {
  ready: boolean;
  /** Project root paths in the saved order; empty for the default order. */
  saved: readonly string[];
  /** Per parent, its children's keys in the saved order. */
  nodes: NodeOrders;
  save(order: readonly string[]): void;
  saveNodes(group: string, order: readonly string[]): void;
  pruneNodes(groups: readonly string[]): void;
  /** Projects hidden from this sidebar (project.hide), kept by the daemon with the order. */
  hidden: readonly HiddenProject[];
  /** Host server ids in the saved manual order; empty for the default order. */
  hosts: readonly string[];
  saveHosts(hosts: readonly string[]): void;
}

export function useProjectOrder(): ProjectOrder {
  const get = useRpc(getProjectOrder);
  const set = useRpc(setProjectOrder);
  const setHosts = useRpc(setHostOrder);
  const setNodes = useRpc(setNodeOrder);
  const prune = useRpc(pruneNodeOrders);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const query = useQuery({
    queryKey: KEY,
    queryFn: (): Promise<Saved> => get({}),
    staleTime: 30_000,
    retry: 2,
  });
  // Shown at once; put back if the daemon does not take it. Only what this change touched is put
  // back, onto whatever the cache holds by then: a hide/unhide answered in the meantime (its
  // hiddenProjects) or another save must not be undone with it. Then the daemon's copy is fetched.
  const optimistic = useCallback(
    (change: (current: Saved) => Saved, revert: (current: Saved, previous: Saved) => Saved, send: () => Promise<unknown>) => {
      const previous = queryClient.getQueryData<Saved>(KEY) ?? { order: NONE, nodes: NO_NODES };
      queryClient.setQueryData<Saved>(KEY, change(previous));
      send().catch(() => {
        const current = queryClient.getQueryData<Saved>(KEY);
        if (current) queryClient.setQueryData<Saved>(KEY, revert(current, previous));
        void queryClient.invalidateQueries({ queryKey: KEY });
        toast.error(t("orderFailed"));
      });
    },
    [queryClient, toast, t],
  );
  const save = useCallback(
    (order: readonly string[]) =>
      optimistic(
        (current) => ({ ...current, order: [...order] }),
        (current, previous) => ({ ...current, order: previous.order }),
        () => set({ order: [...order] }),
      ),
    [optimistic, set],
  );
  const saveHosts = useCallback(
    (hosts: readonly string[]) =>
      optimistic(
        (current) => ({ ...current, hosts: [...hosts] }),
        (current, previous) => ({ ...current, hosts: previous.hosts }),
        () => setHosts({ hosts: [...hosts] }),
      ),
    [optimistic, setHosts],
  );
  const saveNodes = useCallback(
    (group: string, order: readonly string[]) =>
      optimistic(
        (current) => ({ ...current, nodes: { ...current.nodes, [group]: [...order] } }),
        (current, previous) => ({ ...current, nodes: withGroup(current.nodes, group, previous.nodes[group]) }),
        () => setNodes({ group, order: [...order] }),
      ),
    [optimistic, setNodes],
  );
  const pruneNodes = useCallback(
    (groups: readonly string[]) => {
      if (groups.length === 0) return;
      const drop = new Set(groups);
      const current = queryClient.getQueryData<Saved>(KEY);
      if (current) {
        const nextNodes: Record<string, readonly string[]> = {};
        for (const [k, v] of Object.entries(current.nodes)) if (!drop.has(k)) nextNodes[k] = v;
        queryClient.setQueryData<Saved>(KEY, { ...current, nodes: nextNodes });
      }
      prune({ groups: [...drop] }).catch(() => {
        void queryClient.invalidateQueries({ queryKey: KEY });
      });
    },
    [queryClient, prune],
  );
  const saved = query.data?.order ?? NONE;
  const nodes = query.data?.nodes ?? NO_NODES;
  const hidden = query.data?.hiddenProjects ?? NO_HIDDEN;
  const hosts = query.data?.hosts ?? NONE;
  return useMemo(
    () => ({
      ready: query.isSuccess,
      saved,
      nodes,
      hidden,
      hosts,
      save,
      saveNodes,
      saveHosts,
      pruneNodes,
    }),
    [query.isSuccess, saved, nodes, hidden, hosts, save, saveNodes, saveHosts, pruneNodes],
  );
}

/** `nodes` with one group's order set back to `order`, or the group dropped when it had none. */
function withGroup(nodes: NodeOrders, group: string, order: readonly string[] | undefined): NodeOrders {
  const { [group]: _dropped, ...rest } = nodes;
  return order === undefined ? rest : { ...rest, [group]: order };
}
