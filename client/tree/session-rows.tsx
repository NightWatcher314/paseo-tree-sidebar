// The two kinds of session row: a workspace row (its first agent) and an agent row, with their menus.
import { memo, useEffect, useMemo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, usePaseo, useTranslation, useWorkspace, type AgentRef, type TerminalRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { worktreeKey, type WorktreeInfo } from "../../shared/project-rpc";
import { type Lane, type TreeNode } from "../../shared/tree";
import { shownBranches } from "../../shared/sidebar-perf";
import { worktreeBadge, worktreeColor, type Palette, type WorktreeBadgeSpec } from "../look";
import { shortCount } from "../../shared/sidebar-logic";
import { CardDiff, CardLine, CardTitle } from "./hover-card";
import {
  ProviderMark,
  StatusMark,
  WorktreeBadge,
  WorktreeBar,
  WorktreeBranchText,
  WorktreeMark,
  agentBucket,
  isAgentTurnActive,
  mostUrgent,
  workspaceIndicator,
} from "../marks";
import type { Bucket } from "../look";
import { ArchiveModal, useArchive, type ArchiveTarget } from "../archive";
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
  ProjectName,
  SUB_LINE,
  SubLine,
  pinnedProject,
  readSelectionModifiers,
  Row,
  type RowPin,
  RowCapsule,
  HoverActions,
  levelPinItem,
  titleStyle,
  Glyph,
} from "./row";

/** Counts of a workspace's open terminals and scripts; each opens the first of its kind. */
export function TerminalChips({ workspaceKey, height, ctx }: { workspaceKey: string; height?: number; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const entry = useKeyed(ctx.workspaceTerminals, workspaceKey);
  if (!entry) return null;
  const chip = (refs: readonly TerminalRef[], icon: string, label: string) =>
    refs.length > 0 ? (
      <Pressable
        key={icon}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        onPress={() => ctx.getView().navigation.openTerminal(refs[0])}
        style={{ flexDirection: "row", alignItems: "center", gap: 2, height: height ?? ctx.g.titleLine }}
      >
        <Icon name={icon} size={11} color={ctx.p.muted} />
        <Text style={{ fontSize: ctx.g.subFontSize ?? 11, color: ctx.p.muted, fontVariant: ["tabular-nums"] }}>{refs.length}</Text>
      </Pressable>
    ) : null;
  return (
    <>
      {chip(entry.scripts, "Play", t("scriptsOpen", { n: entry.scripts.length }))}
      {chip(entry.terminals, "SquareTerminal", t("terminalsOpen", { n: entry.terminals.length }))}
    </>
  );
}

interface WorkspaceRowProps {
  node: Extract<TreeNode, { kind: "workspace" }>;
  depth: number;
  open: boolean;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}

interface RootAgentSnapshot {
  readonly provider: string;
  readonly title: string | null;
  readonly activeTurn: boolean;
  readonly bucket: Bucket;
}

/** Empty workspaces skip `useAgent` completely so they never subscribe to Paseo's global state source for an agent. */
export const WorkspaceRow = memo(function WorkspaceRow(props: WorkspaceRowProps) {
  const rootAgent = props.node.agentKey ? props.ctx.agentRefs.get(props.node.agentKey) : undefined;
  if (rootAgent) return <WorkspaceRowWithAgent {...props} rootAgent={rootAgent} />;
  return <WorkspaceRowBody {...props} rootAgent={undefined} root={null} />;
});

function WorkspaceRowWithAgent(props: WorkspaceRowProps & { rootAgent: AgentRef }) {
  const rootPendingPerm = useKeyed(props.ctx.pendingPermissions, props.rootAgent.key) === true;
  const root = useAgent(props.rootAgent, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, rootPendingPerm),
  }));
  return <WorkspaceRowBody {...props} root={root} />;
}

function WorkspaceRowBody({
  node,
  depth,
  open,
  lane,
  runningBadge,
  ctx,
  rootAgent,
  root,
}: WorkspaceRowProps & { rootAgent: AgentRef | undefined; root: RootAgentSnapshot | null }) {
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
  const activeSelf = useKeyed(ctx.activeRow, node.key) === true;
  const activeRoot = useKeyed(ctx.activeRow, rootAgent?.key ?? "") === true;
  const active = activeRoot || activeSelf;
  const topPinned = useKeyed(ctx.topPinned, rootAgent?.key ?? "") === true;
  const levelPinned = useKeyed(ctx.levelPinned, node.key) === true;
  // One name per row: the workspace's own title when it has one (usually the better, AI-made
  // one), else the agent's name, else the name Paseo derives. Renaming here sets both.
  const label = ws
    ? workspaceRowLabel({ customTitle: ws.customTitle, name: ws.label, singleAgent: !!rootAgent, agentTitle: root?.title })
    : undefined;
  // Pinned on the agent; a workspace pinned before pins moved to agents still counts.
  const rowPinned = ws ? (rootAgent ? topPinned || ws.pinned : ws.pinned) : false;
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
          }
        : null,
    [reference, ws?.kind, ws?.additions, ws?.deletions],
  );
  const target: ArchiveTarget | null = useMemo(
    () => (rootAgent ? { kind: "agent", ref: rootAgent } : workspaceTarget),
    [rootAgent, workspaceTarget],
  );
  const archive = useArchive(target);
  const cleanup = useArchive(rootAgent && ws?.kind === "worktree" ? workspaceTarget : null);
  const rename = useCarrierRename(reference ?? null, rootAgent ?? null, ws?.title ?? null, ctx.ownHost);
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
  const open_ = () => {
    if (reference) {
      if (ctx.openWorkspaceRow) {
        ctx.openWorkspaceRow(reference, rootAgent ?? null);
      } else {
        const nav = ctx.getView().navigation;
        if (rootAgent) nav.openAgent(rootAgent);
        else nav.openWorkspace(reference);
      }
    } else if (rootAgent) {
      if (ctx.openAgentRow) ctx.openAgentRow(rootAgent);
      else ctx.getView().navigation.openAgent(rootAgent);
    }
  };
  const canArchive = ws ? (rootAgent ? !root?.activeTurn : ws.indicator !== "running") && !hasActiveDescendants : false;
  // A worktree goes only when no session runs in it or under its row.
  const canCleanUp = ws ? ws.indicator !== "running" && !root?.activeTurn && !hasActiveDescendants : false;
  const rowSelected = useKeyed(ctx.selectedRows, node.key) === true;
  const terminals = useKeyed(ctx.workspaceTerminals, node.key);
  const hasTerminals = !!terminals && terminals.scripts.length + terminals.terminals.length > 0;
  const worktree = useKeyed(ctx.worktrees, reference && ws ? worktreeKey(reference.hostId, ws.directory) : "") ?? null;
  const branchesBelow = useKeyed(ctx.branchesBelow, node.key) ?? null;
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
  const bucket = mostUrgent(workspaceIndicator(ws.indicator, root?.bucket), root?.bucket === "needs_input" ? root.bucket : null, below);
  const modal = archive.confirming && target ? (
    <ArchiveModal
      state={archive}
      title={label}
      target={target}
      descendants={totalChildren}
      danger={target.kind === "workspace" && target.worktree}
      p={p}
    />
  ) : null;
  const cleanupModal = cleanup.confirming && workspaceTarget ? (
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
  const renameModal = rename.editing ? (
    <RenameModal
      state={rename}
      fallback={renameFallback(ws.branch, ws.directory)}
      p={p}
      onAiRetitle={canRetitle ? triggerAiRetitle : undefined}
    />
  ) : null;
  // A branch only says something when the row works in its own worktree; rows on the project's
  // checkout would all repeat the same branch.
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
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
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    }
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
    const foldCount = totalChildren + (runningBadge?.count ?? 0);
    const foldOpen = totalChildren > 0 ? open : (runningBadge?.open ?? false);
    const toggleFold = totalChildren > 0 ? () => ctx.toggleNode(node.key, true) : runningBadge?.toggle;
    if (foldCount > 0 && toggleFold) {
      items.push({
        id: "toggle-children",
        label: foldOpen ? te("collapseChildren", { n: foldCount }) : te("expandChildren", { n: foldCount }),
        icon: foldOpen ? "ChevronUp" : "ChevronDown",
        onPress: toggleFold,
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

  const detailLines = (
    <>
      <CardProject projectKey={pinnedProject(node, depth, ctx)} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={ws.branch} p={p} />
      <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
      {ws.additions !== null && ws.deletions !== null ? <CardDiff additions={ws.additions} deletions={ws.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={node.key} ctx={ctx} />
    </>
  );

  const showHoverPin =
    settings.hoverActions.includes("level-pin") && !archive.confirming && !cleanup.confirming && !rename.editing;
  const rowPin: RowPin = {
    global: rowPinned,
    level: levelPinned,
    showOnHover: showHoverPin,
    label: rowPinned ? te("unpin") : levelPinned ? te("unpinLevel") : te("pinLevel"),
    onPress: rowPinned ? togglePin : () => ctx.toggleLevelPin(node.key),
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
      pin={rowPin}
      label={t("openRow", { name: label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) open_();
      }}
      onLongPress={() =>
        rowSelected
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(label, 16, 16, buildMenuItems(), detailLines)
      }
      onContextMenu={(x, y) =>
        rowSelected
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(label, x, y, buildMenuItems(), detailLines)
      }
      card={() => (
        <>
          <CardTitle
            mark={rootAgent && root?.provider ? <ProviderMark provider={root.provider} hostId={rootAgent.hostId} p={p} /> : <Glyph name="FolderGit2" ctx={ctx} />}
            title={label}
            p={p}
          />
          {detailLines}
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !cleanup.confirming && !rename.editing;
        const title = (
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
        );
        const status = (
          <>
            {actions ? (
              <View style={{ flexDirection: "row", gap: 2 }}>
                <HoverActions items={buildMenuItems()} ctx={ctx} />
                {bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} /> : null}
              </View>
            ) : (
              <StatusMark bucket={bucket} p={p} />
            )}
            <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
          </>
        );
        const layout = settings.rowLayout;
        const iconBadge = worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null;
        const branchLine = branch ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
            <View style={{ flexShrink: 0 }}>
              <Icon name="GitBranch" size={12} color={p.muted} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: g.subFontSize ?? 11 }}>
              {branch}
            </Text>
          </View>
        ) : null;
        const hasDiff = ws.additions !== null && ws.deletions !== null;
        const showInlineTerminals = hasTerminals && settings.terminalDisplay !== "rows";
        let body: ReactNode;
        if (layout === "single") {
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                {iconBadge}
                {showInlineTerminals ? <TerminalChips workspaceKey={node.key} ctx={ctx} /> : null}
                {ws.additions !== null && ws.deletions !== null ? <DiffCount additions={ws.additions} deletions={ws.deletions} ctx={ctx} /> : null}
                {status}
              </View>
              {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            </>
          );
        } else {
          // Minimal: title and status only; the rest is in the card. Two lines: a quiet second
          // line, only when the row has something for it.
          const project = pinnedProject(node, depth, ctx);
          const branchText = worktree && badge && showFullBadge ? <WorktreeBranchText info={worktree} spec={badge} p={p} /> : null;
          const subHeight = g.subLine ?? SUB_LINE;
          const sub =
            layout === "two-line" && (project || branchText || branchLine || hasDiff || showInlineTerminals) ? (
              <SubLine
                height={subHeight}
                left={<>{project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null}{branchText}{branchLine}</>}
                right={
                  <>
                    {showInlineTerminals ? <TerminalChips workspaceKey={node.key} height={subHeight} ctx={ctx} /> : null}
                    {ws.additions !== null && ws.deletions !== null ? (
                      <DiffCount additions={ws.additions} deletions={ws.deletions} short lineHeight={subHeight} ctx={ctx} />
                    ) : null}
                  </>
                }
              />
            ) : null;
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                {/* "Same checkout as above" is one small icon: it stays beside the title. */}
                {layout === "two-line" ? iconBadge : null}
                {status}
              </View>
              {sub}
            </>
          );
        }
        return (
          <>
            {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
            {/* The harness's logo always: the capsule folds and opens the row. */}
            {rootAgent && root?.provider ? (
                  <ProviderMark provider={root.provider} hostId={rootAgent.hostId} p={ctx.p} />
                ) : (
                  <Glyph name="FolderGit2" ctx={ctx} />
                )}
            <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
              {body}
              <BranchesBelow branches={branchesBelow} open={open} ctx={ctx} />
              {layout === "single" ? branchLine : null}
            </View>
          </>
        );
      }}
    </Row>
    </>
  );
}

interface AgentRowProps {
  node: Extract<TreeNode, { kind: "agent" }>;
  depth: number;
  open: boolean;
  /** The agent's workspace when it differs from its parent's; shown under the title. */
  away: string | null;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}

interface OwnWorkspaceSnapshot {
  readonly kind: string;
  readonly indicator: PluginWorkspaceSnapshot["indicator"];
  readonly branch: string | null;
  readonly additions: number | null;
  readonly deletions: number | null;
}

/** Plain agent rows skip `useWorkspace` completely; only rows owning a foreign workspace subscribe. */
export const AgentRow = memo(function AgentRow(props: AgentRowProps) {
  const agentWsKey = props.ctx.agentWorkspace.get(props.node.key);
  const agentWsRef = agentWsKey ? (props.ctx.workspaceRefs.get(agentWsKey) ?? null) : null;
  const ownWorkspace = props.away && props.node.ownsWorkspace ? props.away : null;
  const ownWsRef = ownWorkspace ? agentWsRef : null;
  if (ownWorkspace && ownWsRef) {
    return (
      <AgentRowWithOwnWorkspace
        {...props}
        agentWsRef={agentWsRef}
        ownWorkspace={ownWorkspace}
        ownWsRef={ownWsRef}
      />
    );
  }
  return (
    <AgentRowBody
      {...props}
      agentWsRef={agentWsRef}
      ownWorkspace={ownWorkspace}
      ownWsRef={ownWsRef}
      ownWs={null}
    />
  );
});

function AgentRowWithOwnWorkspace(
  props: AgentRowProps & { agentWsRef: WorkspaceRef | null; ownWorkspace: string; ownWsRef: WorkspaceRef },
) {
  const ownWs = useWorkspace(props.ownWsRef, (w) => ({
    kind: w.kind,
    indicator: w.indicator,
    branch: w.branch,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  return <AgentRowBody {...props} ownWs={ownWs} />;
}

function AgentRowBody({
  node,
  depth,
  open,
  away,
  lane,
  runningBadge,
  ctx,
  agentWsRef,
  ownWorkspace,
  ownWsRef,
  ownWs,
}: AgentRowProps & {
  agentWsRef: WorkspaceRef | null;
  ownWorkspace: string | null;
  ownWsRef: WorkspaceRef | null;
  ownWs: OwnWorkspaceSnapshot | null;
}) {
  const reference = ctx.agentRefs.get(node.key);
  const pinned = useKeyed(ctx.topPinned, node.key) === true;
  const levelPinned = useKeyed(ctx.levelPinned, node.key) === true;
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    status: a.status,
    backgroundWork: a.backgroundWork,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    parentAgent: a.parentAgent?.key ?? null,
    cwd: a.cwd,
  }));
  const active = useKeyed(ctx.activeRow, node.key) === true;
  const pendingPerm = useKeyed(ctx.pendingPermissions, reference?.key ?? "") === true;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  const target: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference } : null),
    [reference],
  );
  const rename = useAgentRename(reference ?? null, agent?.title ?? null, ctx.ownHost);
  const togglePin = () => {
    if (reference) ctx.setTopPinned([reference.key], !pinned);
  };
  const ownDiff =
    ownWs && ownWs.additions !== null && ownWs.deletions !== null
      ? { additions: ownWs.additions, deletions: ownWs.deletions }
      : null;
  const isOwnWorktree = !!ownWsRef && ownWs?.kind === "worktree";
  const ownHasChanges = ownDiff !== null && ownDiff.additions + ownDiff.deletions > 0;
  const cleanupTarget: ArchiveTarget | null = useMemo(
    () =>
      isOwnWorktree && ownWsRef
        ? {
            kind: "workspace",
            ref: ownWsRef,
            rootAgent: reference ?? null,
            worktree: true,
            hasChanges: ownHasChanges,
          }
        : null,
    [isOwnWorktree, ownWsRef, reference, ownHasChanges],
  );
  const archive = useArchive(target);
  const cleanup = useArchive(cleanupTarget);
  const canArchive = agent ? !isAgentTurnActive(agent.status) && !hasActiveDescendants : false;
  const canCleanUp =
    isOwnWorktree && agent
      ? ownWs!.indicator !== "running" && !isAgentTurnActive(agent.status) && !hasActiveDescendants
      : false;
  const rowSelected = useKeyed(ctx.selectedRows, node.key) === true;
  const ownTerminals = useKeyed(ctx.workspaceTerminals, ownWorkspace ?? "");
  const hasTerminals = !!ownWorkspace && !!ownTerminals && ownTerminals.scripts.length + ownTerminals.terminals.length > 0;
  const worktree = useKeyed(ctx.worktrees, reference && agent ? worktreeKey(reference.hostId, agent.cwd) : "") ?? null;
  const branchesBelow = useKeyed(ctx.branchesBelow, node.key) ?? null;
  const setRowDescriptor = ctx.setRowDescriptor;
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
      worktree: isOwnWorktree,
      hasChanges: ownHasChanges,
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
    isOwnWorktree,
    ownHasChanges,
    target,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!agent || !reference) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  const modal = archive.confirming && target ? (
    <ArchiveModal
      state={archive}
      title={agent.label}
      target={target}
      descendants={totalChildren}
      danger={false}
      p={p}
    />
  ) : null;
  const cleanupModal = cleanup.confirming && cleanupTarget ? (
    <ArchiveModal
      state={cleanup}
      title={agent.label}
      warning={[t(cleanupTarget.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"), t("cleanUpWorktreeAgents")]
        .map((part) => `• ${part}`)
        .join("\n")}
      danger
      labels={{ heading: t("cleanUpWorktreeTitle"), icon: "FolderX", confirm: t("cleanUpWorktree"), pending: t("archiving"), cancel: t("cancel") }}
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
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    }
    items.push({
      id: "rename",
      label: t("rename"),
      icon: "Pencil",
      disabled: !rename.available,
      disabledReason: rename.available ? undefined : t("renameOtherHost"),
      onPress: rename.begin,
    });
    const foldCount = totalChildren + (runningBadge?.count ?? 0);
    const foldOpen = totalChildren > 0 ? open : (runningBadge?.open ?? false);
    const toggleFold = totalChildren > 0 ? () => ctx.toggleNode(node.key, true) : runningBadge?.toggle;
    if (foldCount > 0 && toggleFold) {
      items.push({
        id: "toggle-children",
        label: foldOpen ? te("collapseChildren", { n: foldCount }) : te("expandChildren", { n: foldCount }),
        icon: foldOpen ? "ChevronUp" : "ChevronDown",
        onPress: toggleFold,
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
    if (isOwnWorktree) {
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

  const bucket = mostUrgent(agentBucket(agent, pendingPerm), below);
  const detailLines = (
    <>
      <CardProject projectKey={pinnedProject(node, depth, ctx) ?? node.foreignProject} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={ownWs?.branch} p={p} />
      <CardLine icon="Folder" p={p}>{agent.cwd}</CardLine>
      {ownDiff ? <CardDiff additions={ownDiff.additions} deletions={ownDiff.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={ownWorkspace} ctx={ctx} />
    </>
  );

  const showHoverPin =
    settings.hoverActions.includes("level-pin") && !archive.confirming && !cleanup.confirming && !rename.editing;
  const rowPin: RowPin = {
    global: pinned,
    level: levelPinned,
    showOnHover: showHoverPin,
    label: pinned ? te("unpin") : levelPinned ? te("unpinLevel") : te("pinLevel"),
    onPress: pinned ? togglePin : () => ctx.toggleLevelPin(node.key),
  };

  return (
    <>
    {modal}
    {cleanupModal}
    {rename.editing ? <RenameModal state={rename} p={p} /> : null}
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      pin={rowPin}
      label={t("openAgentRow", { name: agent.label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) {
          if (ctx.openAgentRow) ctx.openAgentRow(reference);
          else ctx.getView().navigation.openAgent(reference);
        }
      }}
      onLongPress={() =>
        rowSelected
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(agent.label, 16, 16, buildMenuItems(), detailLines)
      }
      onContextMenu={(x, y) =>
        rowSelected
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(agent.label, x, y, buildMenuItems(), detailLines)
      }
      card={() => (
        <>
          <CardTitle mark={<ProviderMark provider={agent.provider} hostId={reference.hostId} p={p} />} title={agent.label} p={p} />
          {detailLines}
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !cleanup.confirming && !rename.editing;
        const title = (
          <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
            {agent.label}
          </Text>
        );
        const status = (
          <>
            {actions ? (
              <View style={{ flexDirection: "row", gap: 2 }}>
                <HoverActions items={buildMenuItems()} ctx={ctx} />
                {bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} /> : null}
              </View>
            ) : (
              <StatusMark bucket={bucket} p={p} />
            )}
            <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
          </>
        );
        const layout = settings.rowLayout;
        const iconBadge = worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null;
        const foreign = node.foreignProject ? <ForeignProjectChip projectKey={node.foreignProject} ctx={ctx} /> : null;
        const showInlineTerminals = hasTerminals && settings.terminalDisplay !== "rows";
        let body: ReactNode;
        if (layout === "single") {
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                {iconBadge}
                {foreign}
                {ownWorkspace && showInlineTerminals ? <TerminalChips workspaceKey={ownWorkspace} ctx={ctx} /> : null}
                {ownDiff ? <DiffCount additions={ownDiff.additions} deletions={ownDiff.deletions} ctx={ctx} /> : null}
                {status}
              </View>
              {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            </>
          );
        } else {
          const project = pinnedProject(node, depth, ctx);
          const branchText = worktree && badge && showFullBadge ? <WorktreeBranchText info={worktree} spec={badge} p={p} /> : null;
          const subHeight = g.subLine ?? SUB_LINE;
          const sub =
            layout === "two-line" && (project || branchText || foreign || ownDiff || showInlineTerminals) ? (
              <SubLine
                height={subHeight}
                left={<>{project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null}{foreign}{branchText}</>}
                right={
                  <>
                    {ownWorkspace && showInlineTerminals ? <TerminalChips workspaceKey={ownWorkspace} height={subHeight} ctx={ctx} /> : null}
                    {ownDiff ? <DiffCount additions={ownDiff.additions} deletions={ownDiff.deletions} short lineHeight={subHeight} ctx={ctx} /> : null}
                  </>
                }
              />
            ) : null;
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                {layout === "two-line" ? iconBadge : null}
                {status}
              </View>
              {sub}
            </>
          );
        }
        return (
          <>
            {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
            <ProviderMark provider={agent.provider} hostId={reference.hostId} p={ctx.p} />
            <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
              {body}
              <BranchesBelow branches={branchesBelow} open={open} ctx={ctx} />
            </View>
          </>
        );
      }}
    </Row>
    </>
  );
}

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
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: (ctx.g.subFontSize ?? 11) + 1, color: p.muted }}>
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

/** "+12 -3", kept whole: it never wraps or gives way to the text beside it. `short` cuts each count to four characters. */
export function DiffCount({
  additions,
  deletions,
  short = false,
  lineHeight,
  ctx,
}: {
  additions: number;
  deletions: number;
  short?: boolean;
  lineHeight?: number;
  ctx: Ctx;
}) {
  const n = short ? shortCount : String;
  return (
    <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: ctx.g.subFontSize ?? 11, lineHeight: lineHeight ?? ctx.g.titleLine, fontVariant: ["tabular-nums"] }}>
      <Text style={{ color: ctx.p.success }}>+{n(additions)}</Text>
      <Text style={{ color: ctx.p.danger }}> -{n(deletions)}</Text>
    </Text>
  );
}

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

/** The card's branch line: the worktree badge's branch in its color, else Paseo's branch. */
export function CardBranch({ worktree, badge, fallback, p }: { worktree: GitWorktree | null; badge: WorktreeBadgeSpec | null; fallback?: string | null; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (worktree && badge) {
    const linked = badge.tone === "linked";
    return (
      <CardLine icon={linked ? "FolderGit2" : "GitBranch"} color={linked ? worktreeColor(p, worktree.worktreePath) : undefined} p={p}>
        {badge.detached ? t("worktreeDetached", { head: badge.label }) : badge.label}
      </CardLine>
    );
  }
  return fallback ? <CardLine icon="GitBranch" p={p}>{fallback}</CardLine> : null;
}

/** The card's project line, for rows that name a project: pinned rows and sessions in another project. */
export function CardProject({ projectKey, ctx }: { projectKey: string | null | undefined; ctx: Ctx }) {
  const reference = projectKey ? ctx.projectRefs.get(projectKey) : undefined;
  return reference ? <CardLine icon="Box" p={ctx.p}><ProjectName reference={reference} /></CardLine> : null;
}

/** The card's terminal and script counts. */
export function CardTerminals({ workspaceKey, ctx }: { workspaceKey: string | null; ctx: Ctx }) {
  const entry = useKeyed(ctx.workspaceTerminals, workspaceKey ?? "");
  if (!workspaceKey || !entry || entry.scripts.length + entry.terminals.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", gap: 10, paddingLeft: 2 }}>
      <TerminalChips workspaceKey={workspaceKey} height={17} ctx={ctx} />
    </View>
  );
}
