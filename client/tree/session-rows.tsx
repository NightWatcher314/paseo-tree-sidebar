// The two kinds of session row: a workspace row (its first agent) and an agent row, with their menus.
import { memo, useEffect, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, usePaseo, useTranslation, useWorkspace, type TerminalRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { worktreeKey } from "../../shared/project-rpc";
import { type Lane, type TreeNode } from "../../shared/tree";
import { shownBranches } from "../../shared/sidebar-perf";
import { worktreeBadge, worktreeColor } from "../look";
import {
  ProviderMark,
  StatusMark,
  WorktreeBadge,
  WorktreeBar,
  WorktreeMark,
  agentBucket,
  isAgentTurnActive,
  mostUrgent,
} from "../marks";
import type { Bucket } from "../look";
import { ArchiveModal, useArchive, type ArchiveTarget, NO_EMPTIED } from "../archive";
import { RenameModal, renameFallback, useAgentRename, useCarrierRename } from "../rename";
import { runAiRetitle } from "../retitle";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle, workspaceRowLabel } from "../workspace-naming";
import { type BranchBelow, type Ctx, type RunningBadge } from "./context";
import {
  ForeignProjectChip,
  PinnedProjectChip,
  readSelectionModifiers,
  Row,
  RowCapsule,
  HoverActions,
  levelPinItem,
  PinMark,
  titleStyle,
  Glyph,
} from "./row";

/** Counts of a workspace's open terminals and scripts; each opens the first of its kind. */
export function TerminalChips({ workspaceKey, ctx }: { workspaceKey: string; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const entry = ctx.workspaceTerminals.get(workspaceKey);
  if (!entry) return null;
  const chip = (refs: readonly TerminalRef[], icon: string, label: string) =>
    refs.length > 0 ? (
      <Pressable
        key={icon}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        onPress={() => ctx.view.navigation.openTerminal(refs[0])}
        style={{ flexDirection: "row", alignItems: "center", gap: 2, height: ctx.g.titleLine }}
      >
        <Icon name={icon} size={11} color={ctx.p.muted} />
        <Text style={{ fontSize: 11, color: ctx.p.muted, fontVariant: ["tabular-nums"] }}>{refs.length}</Text>
      </Pressable>
    ) : null;
  return (
    <>
      {chip(entry.scripts, "Play", t("scriptsOpen", { n: entry.scripts.length }))}
      {chip(entry.terminals, "SquareTerminal", t("terminalsOpen", { n: entry.terminals.length }))}
    </>
  );
}

export const WorkspaceRow = memo(function WorkspaceRow({
  node,
  depth,
  open,
  lane,
  runningBadge,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "workspace" }>;
  depth: number;
  open: boolean;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}) {
  const reference = ctx.workspaceRefs.get(node.key);
  const ws = useWorkspace(reference ?? node.key, (w) => ({
    label: w.title ?? w.name,
    title: w.title,
    customTitle: workspaceCustomTitle(w),
    branch: w.branch,
    directory: w.directory,
    indicator: w.indicator,
    kind: w.kind,
    pinned: w.pinnedAt !== null,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  // The row stands for the workspace's first root agent and opens it: opening the workspace would
  // restore whichever tab was focused last, often a sub-agent's chat. With no agent it is an
  // empty-workspace row, the one kind of row that is not an agent.
  const rootAgent = node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const activeAgent = ctx.view.active.agent?.key ?? null;
  const inWorkspace = ctx.view.active.workspace?.key === node.key;
  const active = rootAgent
    ? activeAgent
      ? activeAgent === rootAgent.key
      : inWorkspace
    : inWorkspace && !activeAgent;
  const root = useAgent(rootAgent ?? node.key, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, ctx.hasPendingPermission(a.ref)),
  }));
  // One name per row: the workspace's own title when it has one (usually the better, AI-made
  // one), else the agent's name, else the name Paseo derives. Renaming here sets both.
  const label = ws
    ? workspaceRowLabel({ customTitle: ws.customTitle, name: ws.label, singleAgent: !!rootAgent, agentTitle: root?.title })
    : undefined;
  // Pinned on the agent; a workspace pinned before pins moved to agents still counts.
  const rowPinned = ws ? (rootAgent ? ctx.isTopPinned(rootAgent.key) || ws.pinned : ws.pinned) : false;
  // Archiving an agent row archives the agent (and, in Paseo, its sub-sessions) and nothing else:
  // its workspace stays, as an empty row, until it is cleaned up on purpose. Cleaning up is the
  // archive of an empty row, or the owning row's "clean up worktree" once nothing runs there.
  const workspaceTarget: ArchiveTarget | null = useMemo(
    () =>
      reference && ws
        ? {
            kind: "workspace",
            ref: reference,
            rootAgent: null,
            worktree: ws.kind === "worktree",
            hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
            emptied: NO_EMPTIED,
          }
        : null,
    [reference, ws?.kind, ws?.additions, ws?.deletions],
  );
  const target: ArchiveTarget | null = useMemo(
    () => (rootAgent ? { kind: "agent", ref: rootAgent, emptied: NO_EMPTIED } : workspaceTarget),
    [rootAgent, workspaceTarget],
  );
  const archive = useArchive(target);
  const cleanup = useArchive(rootAgent && ws?.kind === "worktree" ? workspaceTarget : null);
  const rename = useCarrierRename(reference ?? null, rootAgent ?? null, ws?.title ?? null);
  const beginRename = rename.begin;
  const togglePin = () => {
    if (!reference) return;
    const work: Promise<unknown>[] = [];
    if (rootAgent) {
      ctx.setTopPinned([rootAgent.key], !rowPinned);
      if (rowPinned && ws?.pinned) work.push(paseo.workspaces.ref(reference).setPinned(false));
    } else {
      work.push(paseo.workspaces.ref(reference).setPinned(!rowPinned));
    }
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };
  const open_ = () =>
    rootAgent
      ? ctx.view.navigation.openAgent(rootAgent)
      : reference && ctx.view.navigation.openWorkspace(reference);
  const canArchive = ws ? (rootAgent ? !root?.activeTurn : ws.indicator !== "running") && !hasActiveDescendants : false;
  // A worktree goes only when no session runs in it or under its row.
  const canCleanUp = ws ? ws.indicator !== "running" && !root?.activeTurn && !hasActiveDescendants : false;
  const rowSelected = ctx.isSelected(node.key);
  const setRowDescriptor = ctx.setRowDescriptor;
  useEffect(() => {
    if (!ws || !reference || label === undefined) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "workspace",
      label,
      workspaceRef: reference,
      agentRef: rootAgent ?? null,
      pinned: rowPinned,
      canArchive,
      worktree: ws.kind === "worktree",
      hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
      archiveTarget: target,
      activeTurn: Boolean(root?.activeTurn || ws.indicator === "running"),
      copyRefId: rootAgent ? rootAgent.id : reference.id,
    });
  }, [
    setRowDescriptor,
    node.key,
    rowPinned,
    ws?.kind,
    ws?.additions,
    ws?.deletions,
    ws?.indicator,
    reference,
    label,
    rootAgent,
    canArchive,
    target,
    root?.activeTurn,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!ws || !reference || label === undefined) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const bucket = mostUrgent(ws.indicator, root?.bucket === "needs_input" ? root.bucket : null, below);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={label}
      target={target}
      descendants={totalChildren}
      danger={target.kind === "workspace" && target.worktree}
      p={p}
    />
  ) : null;
  const cleanupModal = workspaceTarget ? (
    <ArchiveModal
      state={cleanup}
      title={label}
      warning={[t(workspaceTarget.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"), t("cleanUpWorktreeAgents")]
        .map((part) => `• ${part}`)
        .join("\n")}
      danger
      labels={{ heading: t("cleanUpWorktreeTitle"), icon: "FolderX", confirm: t("cleanUpWorktree"), pending: t("archiving"), cancel: t("cancel") }}
      p={p}
    />
  ) : null;
  const canRetitle = ctx.retitleAvailable(reference.hostId);
  const triggerAiRetitle = () => runAiRetitle(paseo, reference, rootAgent?.id, toast, te);
  const renameModal = (
    <RenameModal
      state={rename}
      fallback={renameFallback(ws.branch, ws.directory)}
      p={p}
      onAiRetitle={canRetitle ? triggerAiRetitle : undefined}
    />
  );
  // A branch only says something when the row works in its own worktree; rows on the project's
  // checkout would all repeat the same branch.
  const worktree = ctx.worktrees.get(worktreeKey(reference.hostId, ws.directory)) ?? null;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const twoLine = settings.rowLayout === "two-line";
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  // Our badge says it better; Paseo's own branch is the fallback when there is no answer.
  const branch = badgeMode !== "hidden" && !worktree && ws.kind === "worktree" ? ws.branch : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      {
        id: "pin",
        label: rowPinned ? te("unpin") : te("pin"),
        icon: rowPinned ? "PinOff" : "Pin",
        separatorBefore: true,
        onPress: togglePin,
      },
      levelPinItem(node.key, ctx, te),
    ];
    items.push(
      {
        id: "rename",
        label: t("rename"),
        icon: "Pencil",
        onPress: beginRename,
      },
    );

    if (canRetitle) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: triggerAiRetitle,
      });
    }
    if (totalChildren > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: totalChildren }) : te("expandChildren", { n: totalChildren }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(ws.directory).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          const text = rootAgent ? `${ws.label} (${rootAgent.id})` : `${ws.label} (${reference.id})`;
          copyText(text).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t("archive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    if (rootAgent && ws.kind === "worktree") {
      items.push({
        id: "clean-up-worktree",
        label: t("cleanUpWorktree"),
        icon: "FolderX",
        disabled: !canCleanUp,
        disabledReason: !canCleanUp ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: cleanup.begin,
      });
    }
    return items;
  };

  return (
    <>
    {modal}
    {cleanupModal}
    {renameModal}
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openRow", { name: label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) open_();
      }}
      onLongPress={() =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(label, 16, 16, buildMenuItems())
      }
      onContextMenu={(x, y) =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(label, x, y, buildMenuItems())
      }
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
          {/* The harness's logo always: the capsule folds and opens the row. */}
          {rootAgent && root?.provider ? (
                <ProviderMark provider={root.provider} p={ctx.p} />
              ) : (
                <Glyph name="FolderGit2" ctx={ctx} />
              )}
          <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
            {twoLine ? (
              <>
                <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      ...titleStyle(ctx, hovered || active, active),
                      // An empty workspace is a place, not a session: it reads quieter than the rows around it.
                      ...(rootAgent || hovered || active ? null : { color: p.muted, fontStyle: "italic" as const }),
                    }}
                  >
                    {label}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: g.titleLine }}>
                  <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden" }}>
                    <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                    {!(hovered && !archive.confirming && !rename.editing) ? <PinMark global={rowPinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} /> : null}
                    {worktree && badge && showFullBadge ? (
                      <View style={{ flexShrink: 1, minWidth: 0 }}>
                        <WorktreeBadge info={worktree} spec={badge} p={p} />
                      </View>
                    ) : null}
                    {worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null}
                    {branch ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
                        <View style={{ flexShrink: 0 }}>
                          <Icon name="GitBranch" size={12} color={p.muted} />
                        </View>
                        <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: p.muted, fontSize: 11 }}>
                          {branch}
                        </Text>
                      </View>
                    ) : null}
                    <TerminalChips workspaceKey={node.key} ctx={ctx} />
                    {ws.additions !== null && ws.deletions !== null ? (
                      <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: g.titleLine, fontVariant: ["tabular-nums"] }}>
                        <Text style={{ color: p.success }}>+{ws.additions}</Text>
                        <Text style={{ color: p.danger }}> -{ws.deletions}</Text>
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    {hovered && !archive.confirming && !rename.editing ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                        <HoverActions items={buildMenuItems()} unpin={rowPinned ? togglePin : undefined} ctx={ctx} />
                        {bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} /> : null}
                      </View>
                    ) : (
                      <StatusMark bucket={bucket} p={p} />
                    )}
                    <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
                  </View>
                </View>
                <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
              </>
            ) : (
              <>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      ...titleStyle(ctx, hovered || active, active),
                      // An empty workspace is a place, not a session: it reads quieter than the rows around it.
                      ...(rootAgent || hovered || active ? null : { color: p.muted, fontStyle: "italic" as const }),
                    }}
                  >
                    {label}
                  </Text>
                  <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                  {!(hovered && !archive.confirming && !rename.editing) ? <PinMark global={rowPinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} /> : null}
                  {worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null}
                  <TerminalChips workspaceKey={node.key} ctx={ctx} />
                  {ws.additions !== null && ws.deletions !== null ? (
                    <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: g.titleLine, fontVariant: ["tabular-nums"] }}>
                      <Text style={{ color: p.success }}>+{ws.additions}</Text>
                      <Text style={{ color: p.danger }}> -{ws.deletions}</Text>
                    </Text>
                  ) : null}
                  {hovered && !archive.confirming && !rename.editing ? (
                    <View style={{ flexDirection: "row", gap: 2 }}>
                      <HoverActions items={buildMenuItems()} unpin={rowPinned ? togglePin : undefined} ctx={ctx} />
                      {bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} /> : null}
                    </View>
                  ) : (
                    <StatusMark bucket={bucket} p={p} />
                  )}
                  <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
                </View>
                {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
                <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
                {branch ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <View style={{ flexShrink: 0 }}>
                      <Icon name="GitBranch" size={12} color={p.muted} />
                    </View>
                    <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 11 }}>
                      {branch}
                    </Text>
                  </View>
                ) : null}
              </>
            )}
          </View>
        </>
      )}
    </Row>
    </>
  );
});

export const AgentRow = memo(function AgentRow({
  node,
  depth,
  open,
  away,
  lane,
  runningBadge,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "agent" }>;
  depth: number;
  open: boolean;
  /** The agent's workspace when it differs from its parent's; shown under the title. */
  away: string | null;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}) {
  const reference = ctx.agentRefs.get(node.key);
  const pinned = ctx.isTopPinned(node.key);
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    cwd: a.cwd,
  }));
  const active = ctx.view.active.agent?.key === node.key;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  const target: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference, emptied: NO_EMPTIED } : null),
    [reference],
  );
  const rename = useAgentRename(reference ?? null, agent?.title ?? null);
  const togglePin = () => {
    if (reference) ctx.setTopPinned([reference.key], !pinned);
  };
  const archive = useArchive(target);
  const canArchive = agent ? !isAgentTurnActive(agent.status) && !hasActiveDescendants : false;
  const rowSelected = ctx.isSelected(node.key);
  const setRowDescriptor = ctx.setRowDescriptor;
  const agentWsKey = ctx.agentWorkspace.get(node.key);
  const agentWsRef = agentWsKey ? (ctx.workspaceRefs.get(agentWsKey) ?? null) : null;
  useEffect(() => {
    if (!agent || !reference) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "agent",
      label: agent.label,
      workspaceRef: node.ownsWorkspace ? agentWsRef : null,
      agentRef: reference,
      pinned,
      canArchive,
      worktree: false,
      hasChanges: false,
      archiveTarget: target,
      activeTurn: isAgentTurnActive(agent.status),
      copyRefId: reference.id,
    });
  }, [
    setRowDescriptor,
    node.key,
    node.ownsWorkspace,
    agent?.label,
    agent?.status,
    pinned,
    reference,
    agentWsRef,
    canArchive,
    target,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!agent || !reference) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const worktree = ctx.worktrees.get(worktreeKey(reference.hostId, agent.cwd)) ?? null;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const twoLine = settings.rowLayout === "two-line";
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={agent.label}
      target={target}
      descendants={totalChildren}
      danger={false}
      p={p}
    />
  ) : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      {
        id: "pin",
        label: pinned ? te("unpin") : te("pin"),
        icon: pinned ? "PinOff" : "Pin",
        separatorBefore: true,
        onPress: togglePin,
      },
      levelPinItem(node.key, ctx, te),
    ];
    items.push({
      id: "rename",
      label: t("rename"),
      icon: "Pencil",
      disabled: !rename.available,
      disabledReason: rename.available ? undefined : t("renameOtherHost"),
      onPress: rename.begin,
    });
    if (totalChildren > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: totalChildren }) : te("expandChildren", { n: totalChildren }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: items.length > 0,
        onPress: () => {
          copyText(agent.cwd).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          copyText(`${agent.label} (${reference.id})`)
            .then(() => toast.show(te("copiedRef")))
            .catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t("archive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    return items;
  };

  return (
    <>
    {modal}
    <RenameModal state={rename} p={p} />
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openAgentRow", { name: agent.label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) {
          ctx.view.navigation.openAgent(reference);
        }
      }}
      onLongPress={() =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(agent.label, 16, 16, buildMenuItems())
      }
      onContextMenu={(x, y) =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(agent.label, x, y, buildMenuItems())
      }
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
          <ProviderMark provider={agent.provider} p={ctx.p} />
          <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
            {twoLine ? (
              <>
                <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0 }}>
                  <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
                    {agent.label}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: g.titleLine }}>
                  <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden" }}>
                    <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                    {!(hovered && !archive.confirming && !rename.editing) ? <PinMark global={pinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} /> : null}
                    {node.foreignProject ? <ForeignProjectChip projectKey={node.foreignProject} ctx={ctx} /> : null}
                    {worktree && badge && showFullBadge ? (
                      <View style={{ flexShrink: 1, minWidth: 0 }}>
                        <WorktreeBadge info={worktree} spec={badge} p={p} />
                      </View>
                    ) : null}
                    {worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null}
                    {away && node.ownsWorkspace ? <TerminalChips workspaceKey={away} ctx={ctx} /> : null}
                    {away && node.ownsWorkspace ? <DiffStat workspaceKey={away} ctx={ctx} /> : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    {hovered && !archive.confirming && !rename.editing ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                        <HoverActions items={buildMenuItems()} unpin={pinned ? togglePin : undefined} ctx={ctx} />
                      </View>
                    ) : (
                      <StatusMark bucket={mostUrgent(agentBucket(agent, ctx.hasPendingPermission(reference)), below)} p={p} />
                    )}
                    <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
                  </View>
                </View>
                <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
              </>
            ) : (
              <>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                  <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
                    {agent.label}
                  </Text>
                  <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                  {worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null}
                  {!(hovered && !archive.confirming && !rename.editing) ? <PinMark global={pinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} /> : null}
                  {node.foreignProject ? <ForeignProjectChip projectKey={node.foreignProject} ctx={ctx} /> : null}
                  {away && node.ownsWorkspace ? <TerminalChips workspaceKey={away} ctx={ctx} /> : null}
                  {away && node.ownsWorkspace ? <DiffStat workspaceKey={away} ctx={ctx} /> : null}
                  {hovered && !archive.confirming && !rename.editing ? (
                    <View style={{ flexDirection: "row", gap: 2 }}>
                      <HoverActions items={buildMenuItems()} unpin={pinned ? togglePin : undefined} ctx={ctx} />
                    </View>
                  ) : (
                    <StatusMark bucket={mostUrgent(agentBucket(agent, ctx.hasPendingPermission(reference)), below)} p={p} />
                  )}
                  <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
                </View>
                {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
                <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
              </>
            )}
          </View>
        </>
      )}
    </Row>
    </>
  );
});

// ── Running background work and provider sub-agents ────────────────────

/**
 * Under a parent row: the branches its nested sessions work on, e.g. "● feat/x 5 · ● main 3 · +2".
 * The count of sessions is the capsule's; this line only says where they work, the two busiest
 * branches first and how many more. Shown only while the row is collapsed: expanded, the nested
 * rows show their own badges and color bars.
 */
export function BranchesBelow({ branches, open, ctx }: { branches: readonly BranchBelow[] | null; open: boolean; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  if (!branches || branches.length === 0) return null;
  if (open) return null;
  const { p } = ctx;
  const list = branches.map((b) => `${b.label} ${b.count}`).join(", ");
  const { shown, more } = shownBranches(branches);
  return (
    <View
      accessible
      accessibilityLabel={t("branchesBelow", { list })}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name="CornerDownRight" size={12} color={p.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 12, color: p.muted }}>
        {shown.map((b, i) => {
          const color = b.worktreePath ? worktreeColor(p, b.worktreePath) : p.muted;
          return (
            <Text key={`${b.worktreePath ?? ""}|${b.label}`}>
              {i > 0 ? " · " : ""}
              <Text style={{ color }}>● {b.label}</Text>
              <Text style={{ fontVariant: ["tabular-nums"] }}> {b.count}</Text>
            </Text>
          );
        })}
        {more > 0 ? ` · +${more}` : null}
      </Text>
    </View>
  );
}

export function DiffStat({ workspaceKey, ctx }: { workspaceKey: string; ctx: Ctx }) {
  const reference = ctx.workspaceRefs.get(workspaceKey);
  const diff = useWorkspace(reference ?? workspaceKey, (w) => ({
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  if (!diff || diff.additions === null || diff.deletions === null) return null;
  return (
    <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: ctx.g.titleLine, fontVariant: ["tabular-nums"] }}>
      <Text style={{ color: ctx.p.success }}>+{diff.additions}</Text>
      <Text style={{ color: ctx.p.danger }}> -{diff.deletions}</Text>
    </Text>
  );
}
