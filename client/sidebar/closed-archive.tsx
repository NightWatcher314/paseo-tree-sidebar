import { useCallback, useMemo, useRef, useState } from "react";
import { useAgents, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { closedArchiveKeys, type ClosedPartition } from "../../shared/closed-sessions";
import type { TreeNode } from "../../shared/tree";
import type { KeyedStore } from "../keyed-store";
import type { Palette } from "../look";
import { BatchArchiveModal, type SelectedRowDescriptor } from "./batch-actions";
import { extText } from "./ext-strings";

interface ClosedRequest {
  readonly targets: ReadonlyMap<string, string>;
  eligible(key: string): boolean;
}

// Recheck the entire branch, including a possible replacement workspace carrier, before each archive.
function branchId(node: TreeNode): string {
  const members: string[] = [];
  function visit(n: TreeNode) {
    members.push(n.kind === "agent" ? n.key : n.agentKey ?? "");
    n.children.forEach(visit);
  }
  visit(node);
  return JSON.stringify(members.sort());
}

export function useClosedArchive(store: KeyedStore<ClosedPartition>) {
  const [request, setRequest] = useState<ClosedRequest | null>(null);
  const toast = useToast();
  const { t } = useTranslation(extText);
  const notify = useRef(() => {});
  notify.current = () => toast.error(t("closedArchiveChanged"));
  const archiveClosedRows = useCallback((keys: readonly string[], parentKey: string, beforeMs?: number) => {
    const initial = store.get(parentKey);
    const requested = new Set(keys);
    const targets = new Map<string, string>();
    const signatures = new Map<string, string>();
    if (initial) {
      const eligible = new Set(closedArchiveKeys(initial, beforeMs));
      for (const node of initial.closed) {
        const agentKey = node.kind === "agent" ? node.key : node.agentKey;
        if (!agentKey || !requested.has(node.key) || !eligible.has(node.key)) continue;
        targets.set(node.key, agentKey);
        signatures.set(node.key, branchId(node));
      }
    }
    if (targets.size !== requested.size) notify.current();
    if (!targets.size) return;
    setRequest({
      targets,
      eligible(key) {
        const live = store.get(parentKey);
        if (!live || key === live.viewedChildKey) return false;
        const i = live.closed.findIndex((node) => node.key === key);
        if (i < 0 || (beforeMs !== undefined && !(live.lastActivityMs[i]! < beforeMs))) return false;
        const node = live.closed[i]!;
        const agentKey = node.kind === "agent" ? node.key : node.agentKey;
        return targets.get(key) === agentKey && branchId(node) === signatures.get(key);
      },
    });
  }, [store]);
  return { request, archiveClosedRows, cancel: () => setRequest(null) };
}

/** Only the dialog needs these titles. No scrolling, expanding or mounting the selected tree. */
export function ClosedArchive({ request, agentRefs, p, onClose }: {
  request: ClosedRequest;
  agentRefs: ReadonlyMap<string, AgentRef>;
  p: Palette;
  onClose(): void;
}) {
  const agents = useMemo(() => new Set(request.targets.values()), [request]);
  const titles = useAgents({ where: (a) => agents.has(a.ref.key), groupBy: (a) => a.title ?? a.provider });
  const items: SelectedRowDescriptor[] = [];
  const names = new Map<string, string>();
  for (const group of titles) for (const ref of group.items) names.set(ref.key, group.key);
  for (const [key, id] of request.targets) {
    const ref = agentRefs.get(id);
    if (!ref) continue;
    items.push({
      key, kind: "agent", agentRef: ref, workspaceRef: null, label: names.get(id) || ref.id,
      pinned: false, canArchive: true, worktree: false, hasChanges: false, activeTurn: false,
      copyRefId: ref.id, archiveTarget: { kind: "agent", ref },
    });
  }
  return <BatchArchiveModal open items={items} onClose={onClose} onArchivedKeys={() => {}} p={p} closedEligible={request.eligible} />;
}
