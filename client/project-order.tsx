// Hand-set order of projects and sessions: the saved order from the daemon and the
// long-press menu of compact layouts, where a long press used to remove the project directly.
import { useCallback, useMemo } from "react";
import { Pressable, Text } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { getProjectOrder, pruneNodeOrders, setHostOrder, setNodeOrder, setProjectOrder, type NodeOrders } from "../shared/project-order";
import type { HiddenProject } from "../shared/project-rpc";
import type { Palette } from "./look";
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
      saved,
      nodes,
      hidden,
      hosts,
      save,
      saveNodes,
      saveHosts,
      pruneNodes,
    }),
    [saved, nodes, hidden, hosts, save, saveNodes, saveHosts, pruneNodes],
  );
}

/** `nodes` with one group's order set back to `order`, or the group dropped when it had none. */
function withGroup(nodes: NodeOrders, group: string, order: readonly string[] | undefined): NodeOrders {
  const { [group]: _dropped, ...rest } = nodes;
  return order === undefined ? rest : { ...rest, [group]: order };
}

/** Compact layouts have no hover: a long press on a project header offers these two. */
export function ProjectMenu({
  name,
  open,
  onClose,
  onReorder,
  onHide,
  p,
}: {
  name: string;
  open: boolean;
  onClose(): void;
  onReorder(): void;
  onHide(): void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const item = (icon: string, label: string, onPress: () => void, danger = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => {
        onClose();
        onPress();
      }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 10,
        borderRadius: 8,
        backgroundColor: pressed ? p.pressed : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={danger ? p.danger : p.foreground} />
      <Text style={{ color: danger ? p.danger : p.foreground, fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal
      title={name}
      icon={<Icon name="Folder" size={16} color={p.foreground} />}
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Content>
        {item("ArrowUpDown", t("reorder"), onReorder)}
        {item("EyeOff", t("hide"), onHide)}
      </Modal.Content>
    </Modal>
  );
}
