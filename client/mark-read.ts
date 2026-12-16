import { useCallback, useMemo, useRef } from "react";
import { useAgents, useRpc, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { markAgentsRead, markWorkspaceUnread } from "../shared/agent-rpc";
import { indexNodes, unreadAgentsIn } from "../shared/mark-read";
import type { ProjectTree } from "../shared/tree";
import { sidebarText } from "./sidebar-strings";

// Finished turns not yet opened, sub-agents' included: Paseo's own counts include those, and
// marking a row read should clear them too even though the tree does not show them.
const isUnread = (a: PluginAgentSnapshot) => !a.background && a.requiresAttention && a.attentionReason === "finished";

export interface MarkRead {
  /** Unread agents in the row and below it. */
  unreadUnder(nodeKey: string): readonly string[];
  /** Unread agents in the project's rows. */
  unreadInProject(projectKey: string): readonly string[];
  markRead(agentKeys: readonly string[]): void;
  markUnread(workspace: WorkspaceRef): void;
}

export function useMarkReadFromSet(
  blocks: readonly ProjectTree[],
  agentRefs: ReadonlyMap<string, AgentRef>,
  unread: ReadonlySet<string>,
): MarkRead {
  const { t } = useTranslation(sidebarText);
  const toast = useToast();
  const mark = useRpc(markAgentsRead);
  const unreadRpc = useRpc(markWorkspaceUnread);
  const nodes = useMemo(() => indexNodes(blocks), [blocks]);
  const byProject = useMemo(() => new Map(blocks.map((b) => [b.projectKey, b.roots] as const)), [blocks]);

  // Menu-only lookups: read fresh state through refs so unread churn never invalidates sidebar Ctx.
  const latest = useRef({ nodes, byProject, unread, agentRefs });
  latest.current = { nodes, byProject, unread, agentRefs };

  const unreadUnder = useCallback((key: string) => {
    const node = latest.current.nodes.get(key);
    return node ? unreadAgentsIn([node], latest.current.unread) : [];
  }, []);
  const unreadInProject = useCallback(
    (key: string) => unreadAgentsIn(latest.current.byProject.get(key) ?? [], latest.current.unread),
    [],
  );

  const markRead = useCallback(
    (keys: readonly string[]) => {
      const byHost = new Map<string, string[]>();
      for (const key of keys) {
        const ref = latest.current.agentRefs.get(key);
        if (!ref) continue;
        byHost.set(ref.hostId, [...(byHost.get(ref.hostId) ?? []), ref.id]);
      }
      if (byHost.size === 0) return;
      Promise.all(
        [...byHost].map(async ([hostId, agentIds]) => {
          const result = await mark({ hostId, agentIds });
          return result.done ? agentIds.length : 0;
        }),
      )
        .then((counts) => {
          const n = counts.reduce((a, b) => a + b, 0);
          if (n === 0) toast.error(t("markReadOtherHost"));
          else toast.show(t("markReadDone", { n }));
        })
        .catch(() => toast.error(t("markReadFailed")));
    },
    [mark, toast, t],
  );

  const markUnread = useCallback(async ({ hostId, id }: WorkspaceRef) => {
    try {
      const { done } = await unreadRpc({ hostId, workspaceId: id });
      if (done) toast.show(t("markUnreadDone"));
      else toast.error(t("markUnreadFailed"));
    } catch {
      toast.error(t("markUnreadFailed"));
    }
  }, [unreadRpc, toast, t]);

  return { unreadUnder, unreadInProject, markRead, markUnread };
}

export function useMarkRead(blocks: readonly ProjectTree[], agentRefs: ReadonlyMap<string, AgentRef>): MarkRead {
  const unreadRefs = useAgents({ where: isUnread });
  const unread = useMemo(() => new Set(unreadRefs.map((ref) => ref.key)), [unreadRefs]);
  return useMarkReadFromSet(blocks, agentRefs, unread);
}
