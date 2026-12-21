import { useMemo } from "react";
import { useAgents, useProjects, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginProjectSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { noProjectHostId, type ProjectTree, type TreeNode } from "../../shared/tree";
import type { SidebarSortMode } from "../../shared/sidebar-settings";
import {
  parseTimestampMs,
  type NodeMeta,
  type SearchProjectMeta,
  type SearchRowMeta,
} from "../../shared/sidebar-logic";
import { quantizeActivityMs } from "../../shared/sidebar-perf";
import { workspaceCustomTitle, workspaceRowLabel } from "../workspace-naming";

const SEP = "\u001f";
const NEVER = () => false;
const ALWAYS = () => true;
const EMPTY_NODE_META: ReadonlyMap<string, NodeMeta> = new Map();
const EMPTY_PROJECT_META: ReadonlyMap<string, SearchProjectMeta> = new Map();
const EMPTY_ROW_META: ReadonlyMap<string, SearchRowMeta> = new Map();
const EMPTY_PROVIDERS: readonly string[] = [];

export function useSidebarIndex({
  inTree,
  visibleAgent,
  creationGroups,
  sortMode,
  projectSortMode = "manual",
  agentStatus,
}: {
  inTree: (w: PluginWorkspaceSnapshot) => boolean;
  visibleAgent: (a: PluginAgentSnapshot) => boolean;
  creationGroups: readonly { key: string; items: readonly { key: string }[] }[];
  sortMode: SidebarSortMode;
  projectSortMode?: SidebarSortMode;
  agentStatus?: ReadonlyMap<string, { readonly historySortMs?: number }>;
}): ReadonlyMap<string, NodeMeta> {
  const needTimestamps = sortMode !== "manual" || projectSortMode !== "manual";
  const needActivity = sortMode === "last_activity" || projectSortMode === "last_activity";

  // Manual mode never subscribes to timestamps (where returns false -> constant []).
  const workspaceGroups = useWorkspaces({
    where: needTimestamps ? inTree : NEVER,
    groupBy: (w) => [w.lastPromptAt ?? "", w.createdAt ?? ""].join(SEP),
  });

  // In `last_prompt` mode, omit `lastActivityAt` entirely so streaming turns never trigger sidebar
  // re-renders. In `last_activity` mode, quantize `lastActivityAt` to coarse 15s buckets so rapid
  // token/tool ticks within the same window keep group keys identical.
  const activityGroups = useAgents({
    where: needActivity ? visibleAgent : NEVER,
    groupBy: (a) => {
      const activity = agentStatus?.get(a.ref.key)?.historySortMs ?? parseTimestampMs(a.lastActivityAt);
      return [String(quantizeActivityMs(activity)), a.createdAt, a.workspace.key].join(SEP);
    },
  });
  const agentGroups = needActivity ? activityGroups : creationGroups;

  return useMemo(() => {
    if (!needTimestamps) return EMPTY_NODE_META;

    const nodeMeta = new Map<string, NodeMeta>();
    // Track per-workspace max agent activity so workspace rows stay accurate when sorted by last_activity.
    const wsActivity = new Map<string, number>();

    for (const group of agentGroups) {
      if (needActivity) {
        const [bucketMsStr = "0", createdAt = "", workspaceKey = ""] = String(group.key).split(SEP);
        const lastActivityMs = Number(bucketMsStr) || 0;
        const createdMs = parseTimestampMs(createdAt);

        for (const ref of group.items) {
          nodeMeta.set(ref.key, {
            lastPromptMs: 0,
            lastActivityMs,
            createdMs,
          });
          if (workspaceKey) {
            const prev = wsActivity.get(workspaceKey) ?? 0;
            if (lastActivityMs > prev) wsActivity.set(workspaceKey, lastActivityMs);
          }
        }
      } else {
        const createdMs = parseTimestampMs(String(group.key));
        for (const ref of group.items) {
          nodeMeta.set(ref.key, {
            lastPromptMs: 0,
            lastActivityMs: 0,
            createdMs,
          });
        }
      }
    }

    for (const group of workspaceGroups) {
      const [lastPromptAt = "", createdAt = ""] = String(group.key).split(SEP);
      const lastPromptMs = parseTimestampMs(lastPromptAt);
      const createdMs = parseTimestampMs(createdAt);

      for (const ref of group.items) {
        const agentActivityMs = needActivity ? (wsActivity.get(ref.key) ?? 0) : 0;
        nodeMeta.set(ref.key, {
          lastPromptMs,
          lastActivityMs: Math.max(agentActivityMs, lastPromptMs, createdMs),
          createdMs,
        });
      }
    }

    return nodeMeta;
  }, [needTimestamps, needActivity, workspaceGroups, agentGroups]);
}

export interface SidebarSearchIndex {
  readonly projectMeta: ReadonlyMap<string, SearchProjectMeta>;
  readonly rowMeta: ReadonlyMap<string, SearchRowMeta>;
  readonly availableProviders: readonly string[];
}

/**
 * Lazy search & filter metadata index.
 * When both `active` and `needProviders` are false (the steady state), every collection hook uses
 * `where: NEVER`, adding zero subscription or re-render cost to the sidebar.
 */
export function useSidebarSearchIndex({
  active,
  needProviders,
  inTree,
  visibleAgent,
  tree,
  rowBranches,
  isChatProject,
  chatTitle,
  noProjectTitle = "No project",
}: {
  active: boolean;
  needProviders: boolean;
  inTree: (w: PluginWorkspaceSnapshot) => boolean;
  visibleAgent: (a: PluginAgentSnapshot) => boolean;
  tree: readonly ProjectTree[];
  rowBranches: ReadonlyMap<string, { readonly label: string }>;
  isChatProject: (projectKey: string) => boolean;
  chatTitle: string;
  noProjectTitle?: string;
}): SidebarSearchIndex {
  const subscribeAgents = active || needProviders;

  const projectGroups = useProjects({
    where: active ? ALWAYS : NEVER,
    groupBy: (pr: PluginProjectSnapshot) => [pr.displayName, pr.rootPath].join(SEP),
  });

  const workspaceGroups = useWorkspaces({
    where: active ? inTree : NEVER,
    groupBy: (w) => [workspaceCustomTitle(w) ?? "", w.title ?? w.name, w.branch ?? ""].join(SEP),
  });

  const agentGroups = useAgents({
    where: subscribeAgents ? visibleAgent : NEVER,
    groupBy: active ? (a) => [a.title ?? "", a.provider].join(SEP) : (a) => a.provider,
  });

  return useMemo((): SidebarSearchIndex => {
    if (!active && !needProviders) {
      return {
        projectMeta: EMPTY_PROJECT_META,
        rowMeta: EMPTY_ROW_META,
        availableProviders: EMPTY_PROVIDERS,
      };
    }

    const providersSet = new Set<string>();
    const agentInfo = new Map<string, { title: string; provider: string }>();

    for (const group of agentGroups) {
      if (active) {
        const [title = "", provider = ""] = String(group.key).split(SEP);
        if (provider) providersSet.add(provider);
        for (const ref of group.items) {
          agentInfo.set(ref.key, { title, provider });
        }
      } else {
        const provider = String(group.key);
        if (provider) providersSet.add(provider);
      }
    }

    const availableProviders =
      providersSet.size === 0 ? EMPTY_PROVIDERS : [...providersSet].sort((a, b) => a.localeCompare(b));

    if (!active) {
      return {
        projectMeta: EMPTY_PROJECT_META,
        rowMeta: EMPTY_ROW_META,
        availableProviders,
      };
    }

    const projectMeta = new Map<string, SearchProjectMeta>();
    for (const group of projectGroups) {
      const [displayName = "", rootPath = ""] = String(group.key).split(SEP);
      for (const ref of group.items) {
        projectMeta.set(ref.key, {
          name: isChatProject(ref.key) ? chatTitle : displayName,
          rootPath,
          hostId: ref.hostId,
        });
      }
    }
    for (const block of tree) {
      const hostId = noProjectHostId(block.projectKey);
      if (hostId !== null) {
        projectMeta.set(block.projectKey, {
          name: noProjectTitle,
          rootPath: "",
          hostId,
        });
      }
    }

    const rowMeta = new Map<string, SearchRowMeta>();
    for (const [key, info] of agentInfo) {
      rowMeta.set(key, {
        title: info.title || info.provider,
        branch: rowBranches.get(key)?.label ?? null,
        provider: info.provider || null,
      });
    }

    // Only compact rows borrow their chat's provider. Pinning the only chat
    // gives it a separate row, while its title may still name the workspace.
    const workspaceRows = new Map<string, Extract<TreeNode, { kind: "workspace" }>>();
    for (const block of tree) for (const node of block.roots) {
      if (node.kind === "workspace") workspaceRows.set(node.key, node);
    }
    for (const group of workspaceGroups) {
      const [customTitle = "", name = "", branch = ""] = String(group.key).split(SEP);
      for (const ref of group.items) {
        const row = workspaceRows.get(ref.key);
        const rootAgentKey = row?.agentKey ?? row?.primaryAgentKey;
        const rootAgent = rootAgentKey ? agentInfo.get(rootAgentKey) : undefined;
        const title = workspaceRowLabel({
          customTitle, name, singleAgent: !!row?.agentKey, agentTitle: rootAgent?.title,
          primaryTitle: row?.primaryAgentKey ? rootAgent?.title : null,
        });
        const liveBranch = rowBranches.get(ref.key)?.label ?? (branch || null);
        rowMeta.set(ref.key, {
          title,
          ...(row?.agentKey && rootAgent?.title && rootAgent.title !== title ? { chatTitle: rootAgent.title } : {}),
          branch: liveBranch,
          provider: row?.agentKey ? rootAgent?.provider ?? null : null,
        });
      }
    }

    return { projectMeta, rowMeta, availableProviders };
  }, [active, needProviders, projectGroups, workspaceGroups, agentGroups, tree, rowBranches, isChatProject, chatTitle, noProjectTitle]);
}
