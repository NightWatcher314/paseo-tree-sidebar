import { useCallback, useMemo, useRef } from "react";
import { useRpc, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { markAgentsRead, markWorkspaceUnread, MAX_MARK_READ_AGENTS } from "../shared/agent-rpc";
import { unreadAgentsIn } from "../shared/mark-read";
import type { ProjectTree, TreeNode } from "../shared/tree";
import { sidebarText } from "./sidebar-strings";

export interface MarkRead {
  /** Unread agents in the row and below it. */
  unreadUnder(nodeKey: string): readonly string[];
  /** Unread agents in the project's rows. */
  unreadInProject(projectKey: string): readonly string[];
  markRead(agentKeys: readonly string[]): void;
  markUnread(workspace: WorkspaceRef): void;
}

export function useMarkRead(
  nodes: ReadonlyMap<string, TreeNode>,
  agentRefs: ReadonlyMap<string, AgentRef>,
  unread: ReadonlySet<string>,
  projectBlocks: readonly ProjectTree[],
): MarkRead {
  const { t } = useTranslation(sidebarText);
  const toast = useToast();
  const mark = useRpc(markAgentsRead);
  const unreadRpc = useRpc(markWorkspaceUnread);
  // A moved pin still has a row menu. Its old project must not clear its notifications.
  const byProject = useMemo(() => new Map(projectBlocks.map((b) => [b.projectKey, b.roots] as const)), [projectBlocks]);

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
      const byHost = new Map<string, Set<string>>();
      for (const key of keys) {
        const ref = latest.current.agentRefs.get(key);
        if (!ref) continue;
        let ids = byHost.get(ref.hostId);
        if (!ids) byHost.set(ref.hostId, ids = new Set());
        ids.add(ref.id);
      }
      if (byHost.size === 0) return;
      Promise.all(
        [...byHost].map(async ([hostId, ids]) => {
          const all = [...ids];
          let count = 0;
          for (let offset = 0; offset < all.length; offset += MAX_MARK_READ_AGENTS) {
            const agentIds = all.slice(offset, offset + MAX_MARK_READ_AGENTS);
            const result = await mark({ hostId, agentIds });
            if (result.done) count += agentIds.length;
          }
          return count;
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
