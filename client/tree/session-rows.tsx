// Workspace titles open the main chat. Only explicit resume and empty workspaces restore the layout.
import { memo, useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import { useAgent, usePaseo, useTranslation, useWorkspace, type AgentRef, type TerminalRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { worktreeKey, type WorktreeInfo } from "../../shared/project-rpc";
import { isNoProjectKey, type Lane, type TreeNode } from "../../shared/tree";
import { projectPinKey, workspacePinKey } from "../../shared/pin-groups";
import { shownBranches } from "../../shared/sidebar-perf";
import { worktreeBadge, worktreeColor, type Palette, type WorktreeBadgeSpec } from "../look";
import { renderSessionContent, TerminalCount } from "./session-content";
import { CardDiff, CardLine, CardTitle } from "./hover-card";
import { ProviderMark, WorktreeBar, isAgentTurnActive } from "../marks";
import { ArchiveModal, useArchive, type ArchiveTarget } from "../archive";
import { RenameModal, renameFallback, useAgentRename, useCarrierRename } from "../rename";
import { runAiRetitle } from "../retitle";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle, workspaceRowLabel } from "../workspace-naming";
import { type BranchBelow, type Ctx, type DragTarget, type RunningBadge } from "./context";
import {
  ForeignProjectChip,
  ProjectName,
  pinnedProject,
  readSelectionModifiers,
  Row,
  type RowPin,
  RowCapsule,
  HoverActions,
  titleStyle,
  Glyph,
} from "./row";

/** Move up / Move down within the row's band, when that band can be reordered and shows another row. */
function moveItems(target: DragTarget, ctx: Ctx, t: (key: "moveUp" | "moveDown") => string): ContextMenuItem[] {
  if (!ctx.canMoveItem(target.group)) return [];
  const place = ctx.itemPlace(target);
  if (!place || place.last < 1) return [];
  const { group, key } = target;
  return [
    { id: "move-up", label: t("moveUp"), icon: "ArrowUp", disabled: place.index === 0, onPress: () => ctx.moveItem(group, key, -1) },
    { id: "move-down", label: t("moveDown"), icon: "ArrowDown", disabled: place.index >= place.last, onPress: () => ctx.moveItem(group, key, 1) },
  ];
}

/** Counts of a workspace's open terminals and scripts; each opens the first of its kind. */
export function TerminalChips({ workspaceKey, height, ctx }: { workspaceKey: string; height?: number; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const entry = useKeyed(ctx.workspaceTerminals, workspaceKey);
  if (!entry) return null;
  const chip = (refs: readonly TerminalRef[], icon: string, label: string) =>
    refs.length > 0 ? (
      <TerminalCount
        key={icon}
        icon={icon}
        count={refs.length}
        height={height ?? ctx.g.titleLine}
        p={ctx.p}
        g={ctx.g}
        action={{ label, open: () => ctx.beginNavigation().navigation.openTerminal(refs[0]) }}
      />
    ) : null;
  return (
    <>
      {chip(entry.scripts, "Play", t("scriptsOpen", { n: entry.scripts.length }))}
      {chip(entry.terminals, "SquareTerminal", t("terminalsOpen", { n: entry.terminals.length }))}
    </>
  );
}

interface WorkspaceRowProps {
  panelFocused?: boolean;
  mainVisible?: boolean;
  mergedMain?: string;
  node: Extract<TreeNode, { kind: "workspace" }>;
  depth: number;
  open: boolean;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  /** The row's place in its band, for Move up / Move down. */
  dragTarget: DragTarget;
  ctx: Ctx;
}

interface RootAgentSnapshot {
  readonly provider: string;
  readonly title: string | null;
  readonly activeTurn: boolean;
}

/** Empty workspaces skip `useAgent` completely so they never subscribe to Paseo's global state source for an agent. */
export const WorkspaceRow = memo(function WorkspaceRow(props: WorkspaceRowProps) {
  const key = props.node.agentKey ?? props.node.primaryAgentKey;
  const rootAgent = key ? props.ctx.agentRefs.get(key) : undefined;
  if (rootAgent) return <WorkspaceRowWithAgent {...props} rootAgent={rootAgent} />;
  return <WorkspaceRowBody {...props} rootAgent={undefined} root={null} />;
});

function WorkspaceRowWithAgent(props: WorkspaceRowProps & { rootAgent: AgentRef }) {
  const root = useAgent(props.rootAgent, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
  }));
  // A grouped workspace can borrow a missing title from its primary chat, but its actions
  // must stay on the workspace itself.
  return <WorkspaceRowBody {...props} rootAgent={props.node.agentKey ? props.rootAgent : undefined} root={root} />;
}

function WorkspaceRowBody({
  node,
  depth,
  open,
  lane,
  runningBadge,
  dragTarget,
  ctx,
  panelFocused,
  mainVisible,
  mergedMain,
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
  const time = useKeyed(ctx.times, ctx.settings.showSessionTime ? node.key : "");
  const fullSummary = useKeyed(ctx.descendantSummary, node.key);
  const matched = useKeyed(ctx.searchSummary ?? ctx.descendantSummary, ctx.filtering ? node.key : "");
  const summary = ctx.filtering ? matched : fullSummary;
  const hasActiveDescendants = fullSummary?.hasActiveDescendants ?? false;
  const activeSelf = useKeyed(ctx.activeRow, node.key) === true;
  const activeRoot = useKeyed(ctx.activeRow, rootAgent?.key ?? mergedMain ?? "") === true;
  const primary = rootAgent ?? (node.primaryAgentKey ? ctx.agentRefs.get(node.primaryAgentKey) : undefined);
  const ownBucket = useKeyed(ctx.agentBuckets, primary?.key ?? "");
  const foldedChat = useKeyed(ctx.activeNodeChild, !open && node.primaryAgentKey ? node.key : "");
  const active = !panelFocused && (activeRoot || activeSelf || foldedChat !== undefined);
  const topPinned = useKeyed(ctx.topPinned, node.key) === true;
  const levelPinned = useKeyed(ctx.levelPinned, node.key) === true;
  const label = ws
    ? workspaceRowLabel({
        customTitle: ws.customTitle, name: ws.label, singleAgent: !!rootAgent,
        agentTitle: root?.title, primaryTitle: node.primaryAgentKey ? root?.title : null,
      })
    : undefined;
  const rowPinned = topPinned || !!ws?.pinned;
  const grouped = !!node.primaryAgentKey;
  const target: ArchiveTarget | null = useMemo(
    () => reference && ws
      ? { kind: "workspace", ref: reference, worktree: ws.kind === "worktree",
        hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0 }
      : null,
    [reference, ws?.kind, ws?.additions, ws?.deletions],
  );
  const chat = rootAgent ?? (mergedMain ? primary : undefined);
  const chatTarget: ArchiveTarget | null = useMemo(
    () => chat ? { kind: "agent", ref: chat } : null,
    [chat],
  );
  const archive = useArchive(target, ctx.archiveGuard);
  const chatArchive = useArchive(chatTarget, ctx.archiveGuard);
  const rename = useCarrierRename(reference ?? null, rootAgent ?? null, ws?.title ?? null, ctx.ownHost);
  const beginRename = rename.begin;
  const togglePin = () => {
    if (!reference) return;
    ctx.setPins([workspacePinKey(reference.key)], !rowPinned);
    if (rowPinned && ws?.pinned) {
      void paseo.workspaces.ref(reference).setPinned(false).catch(() => toast.error(te("pinFailed")));
    }
  };
  const open_ = () => {
    if (reference) ctx.openWorkspaceRow(reference, root ? primary : undefined);
  };
  const canArchive = !!ws && ws.indicator !== "running" && !root?.activeTurn && !hasActiveDescendants;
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
      nativePinned: ws.pinned,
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
    ws?.pinned,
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
  // The header icon and the default click target always use the same chat.
  // Workspace rename and bulk selection keep their original targets.
  const mark = primary && root?.provider
    ? <ProviderMark provider={root.provider} hostId={primary.hostId} p={p} />
    : <Glyph name={grouped ? "Layers" : "FolderGit2"} ctx={ctx} />;
  // A grouped workspace's indicator can belong to a different chat.
  const bucket = ownBucket ?? ((grouped && primary) || ws.indicator === "attention" ? "done" : ws.indicator);
  const chatName = root?.title && root.title !== label ? root.title : null;
  const modal = archive.confirming && target ? (
    <ArchiveModal
      state={archive}
      title={rootAgent && chatName ? `${label} · ${chatName}` : label}
      target={target}
      descendants={fullSummary?.totalCount ?? 0}
      danger
      labels={{ heading: te("workspaceArchive"), icon: "Archive", confirm: te("workspaceArchive"), pending: t("archiving"), cancel: t("cancel") }}
      p={p}
    />
  ) : null;
  const chatModal = chatArchive.confirming && chatTarget ? (
    <ArchiveModal state={chatArchive} title={root?.title || label} target={chatTarget}
      descendants={ctx.archiveStore.get(chatTarget.ref.key)?.totalCount ?? 0} danger={false} p={p} />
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
  const badgeMode = settings.worktreeBadgeMode;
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
    ];
    if (settings.showPinnedSection || rowPinned) {
      items.push({
        id: "pin", label: rowPinned ? te("unpin") : te("pin"),
        icon: rowPinned ? "PinOff" : "Pin", separatorBefore: true, onPress: togglePin,
      });
    }
    if (primary) {
      items.unshift({ id: "resume-workspace", label: te("resumeWorkspace"), icon: "History",
        onPress: () => ctx.resumeWorkspace(reference) });
      if (chat) {
        items.push({ id: "pin-chat", label: te("pinMainChat"), icon: "Pin", onPress: () => {
          ctx.setPins([chat.key], true);
          if (!ctx.nodeOpen.get(node.key)) ctx.toggleNode(node.key, true);
        } });
      }
    }
    items.push({
      id: "project-pin", label: te(levelPinned ? "removeProjectPriority" : "pinToProject"),
      icon: levelPinned ? "PinOff" : "FolderUp",
      onPress: () => ctx.setPins([projectPinKey(node.key)], !levelPinned),
    });
    // A saved chat can be absent or folded into a single workspace row. Keep reset reachable.
    const manual = ctx.mainChats.get(node.key) !== undefined;
    if (manual || chat) {
      items.push({ id: "workspace-main", label: te(manual ? "autoMainChat" : "setMainChat"),
        icon: manual ? "RotateCcw" : "MessageSquare",
        onPress: () => ctx.setMainChat(node.key, manual ? null : chat!.key) });
    }
    if (!levelPinned && ctx.legacyPins.get(node.key)) {
      items.push({ id: "level-pin", label: te("forgetLegacyPin"), icon: "PinOff",
        onPress: () => ctx.setPins([node.key], false) });
    }
    if (settings.showPinnedSection) {
      const key = workspacePinKey(reference.key);
      items.push({
        id: "pin-group", label: te(rowPinned ? "pinGroupChoose" : "pinGroupAdd"), icon: "FolderInput",
        onPress: () => ctx.choosePinGroup(key, label),
      });
    }
    if (primary && ctx.focusedKey !== node.key) {
      items.unshift({ id: "focus-session", label: te("focusWorkspace"), icon: "Focus", onPress: () => ctx.focusSession(node.key, label) });
    }
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    } else if (reference.hostId === ctx.ownHost && primary && bucket === "done" && ws.indicator === "done" &&
        !root?.activeTurn && !hasActiveDescendants) {
      // The daemon picks an eligible root chat, independently of the configured main chat.
      items.push({
        id: "mark-unread",
        label: t("markUnread"),
        icon: "Mail",
        onPress: () => ctx.markUnread(reference),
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

    if (primary && depth === 0 && !ctx.filtering && !ctx.focusedKey && !ctx.pinnedScope && !rowPinned && !levelPinned) {
      items.push({
        id: "workspace-chats", label: te("separateChats"), icon: "List", separatorBefore: true,
        description: te("separateChatsDescription"), accessibilityHint: te("separateChatsHint", { name: ws.label || label }),
        onPress: () => ctx.setWorkspaceChats(node.key, true),
      });
    }
    if (canRetitle) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: triggerAiRetitle,
      });
    }
    items.push(...moveItems(dragTarget, ctx, t));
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
        label: te("workspaceArchive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    if (chat) {
      items.push({
        id: "archive-chat",
        label: t("archiveChat"),
        icon: "Archive",
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: chatArchive.begin,
      });
    }
    return items;
  };

  const detailLines = (
    <>
      {chatName ? <CardLine icon="MessageSquare" p={p}>{chatName}</CardLine> : null}
      {time ? <CardLine icon="Clock" p={p}>{te("sessionTimeDetail", { time: time.full })}</CardLine> : null}
      <CardProject projectKey={pinnedProject(node, depth, ctx)} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={ws.branch} p={p} />
      <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
      {ws.additions !== null && ws.deletions !== null ? <CardDiff additions={ws.additions} deletions={ws.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={node.key} ctx={ctx} />
    </>
  );

  const showHoverPin =
    settings.hoverActions.includes("level-pin") && !archive.confirming && !chatArchive.confirming && !rename.editing;
  const projectPin = levelPinned && !ctx.pinnedScope;
  const projectOnly = !settings.showPinnedSection && !rowPinned;
  const rowPin: RowPin = {
    global: rowPinned && !projectPin,
    level: levelPinned,
    showOnHover: showHoverPin,
    label: projectPin ? te("removeProjectPriority") : rowPinned ? te("unpin") : te(projectOnly ? "pinToProject" : "pin"),
    onPress: projectPin || projectOnly ? () => ctx.setPins([projectPinKey(node.key)], !levelPinned) : togglePin,
  };

  return (
    <>
    {modal}
    {chatModal}
    {renameModal}
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      pin={rowPin}
      label={t("openRow", { name: label })}
      hint={time ? te("sessionTimeDetail", { time: time.full }) : undefined}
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
          <CardTitle mark={mark} title={label} p={p} />
          {detailLines}
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !chatArchive.confirming && !rename.editing;
        const title = (
          <Text
            numberOfLines={1}
            style={{
              ...titleStyle(ctx, hovered || active || (open && grouped), active),
              // An empty workspace is a place, not a session: it reads quieter than the rows around it.
              ...(rootAgent || grouped || runningBadge?.tabCount || hovered || active ? null : { color: p.muted, fontStyle: "italic" as const }),
            }}
          >
            {label}
          </Text>
        );
        const layout = settings.rowLayout;
        const project = pinnedProject(node, depth, ctx);
        const showTerminals = (layout !== "quiet" || !primary) && hasTerminals && settings.terminalDisplay === "chip";
        return (
          <>
            {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
            {mark}
            {renderSessionContent({
              layout, g, p, title, time: time?.short,
              status: bucket,
              actions: actions ? <HoverActions items={buildMenuItems()} depth={depth} ctx={ctx} /> : null,
              capsule: <RowCapsule node={node} open={open} mainVisible={mainVisible} summary={summary} running={runningBadge} ctx={ctx} />,
              project: project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null,
              worktree: worktree && badge && badgeMode !== "hidden"
                ? { info: worktree, spec: badge, iconOnly: badgeMode === "icon" || !!lane?.joinAbove }
                : null,
              terminals: showTerminals
                ? <TerminalChips workspaceKey={node.key} height={layout === "two-line" ? g.subLine : g.titleLine} ctx={ctx} />
                : null,
              branch,
              diff: ws.additions !== null && ws.deletions !== null ? { additions: ws.additions, deletions: ws.deletions } : null,
              below: <BranchesBelow branches={branchesBelow} open={open} ctx={ctx} />,
            })}
          </>
        );
      }}
    </Row>
    </>
  );
}

/** A conversation never owns workspace actions, even when focused or pinned. */
export const AgentRow = memo(function AgentRow({
  node, depth, open, lane, runningBadge, dragTarget, ctx,
}: {
  node: Extract<TreeNode, { kind: "agent" }>;
  depth: number;
  open: boolean;
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  dragTarget: DragTarget;
  ctx: Ctx;
}) {
  const agentWsKey = ctx.agentWorkspace.get(node.key);
  const agentWsRef = agentWsKey ? ctx.workspaceRefs.get(agentWsKey) : undefined;
  const reference = ctx.agentRefs.get(node.key);
  const workspaceInfo = useKeyed(ctx.separateWorkspaceInfo, agentWsKey ?? "");
  const separate = !!node.separateWorkspace || workspaceInfo !== undefined;
  const pinned = useKeyed(separate ? ctx.legacyPins : ctx.levelPinned, node.key) === true;
  const pinDisabled = separate && !pinned;
  const chosen = useKeyed(ctx.mainChats, agentWsRef?.key ?? "");
  const main = chosen ? chosen === node.key : !!node.primary;
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    status: a.status,
    cwd: a.cwd,
  }));
  const active = useKeyed(ctx.activeRow, node.key) === true;
  const time = useKeyed(ctx.times, ctx.settings.showSessionTime ? node.key : "");
  // Focus can show the main chat without its workspace header.
  const underHeader = main && !separate && depth > 0 && (!ctx.focusedKey || ctx.focusedKey === agentWsKey);
  const headerTime = useKeyed(ctx.times, underHeader && time && agentWsKey ? agentWsKey : "");
  const bucket = useKeyed(ctx.agentBuckets, reference?.key ?? "") ?? "done";
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.filtering ? ctx.searchSummary : ctx.descendantSummary, node.key);
  const archiveScope = useKeyed(ctx.archiveStore ?? ctx.descendantSummary, node.key);
  const hasActiveDescendants = archiveScope?.hasActiveDescendants ?? false;
  const target: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference } : null),
    [reference],
  );
  const rename = useAgentRename(reference ?? null, agent?.title ?? null, ctx.ownHost);
  const togglePin = () => {
    if (!reference || pinDisabled) return;
    ctx.setPins([reference.key], !pinned);
    if (pinned && node.sourceParent && !ctx.nodeOpen.get(node.sourceParent)) {
      ctx.toggleNode(node.sourceParent, true);
    }
  };
  const archive = useArchive(target, ctx.archiveGuard);
  const canArchive = agent ? !isAgentTurnActive(agent.status) && !hasActiveDescendants : false;
  const rowSelected = useKeyed(ctx.selectedRows, node.key) === true;
  const terminals = useKeyed(ctx.workspaceTerminals, ctx.settings.terminalDisplay === "chip" ? node.panelWorkspace ?? "" : "");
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
      workspaceRef: null,
      agentRef: reference,
      pinned,
      pinDisabled,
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
    agent?.label,
    agent?.status,
    pinned,
    pinDisabled,
    reference,
    canArchive,
    target,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!agent || !reference) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const badge = worktreeBadge(worktree);
  const badgeMode = settings.worktreeBadgeMode;
  const modal = archive.confirming && target ? (
    <ArchiveModal
      state={archive}
      title={agent.label}
      target={target}
      descendants={archiveScope?.totalCount ?? totalChildren}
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
        label: pinned ? te("unpinLevel") : te("pinLevel"),
        icon: pinned ? "PinOff" : "Pin",
        disabled: pinDisabled,
        disabledReason: pinDisabled ? te("groupBeforePin") : undefined,
        separatorBefore: true,
        onPress: togglePin,
      },
    ];
    if (agentWsRef && agentWsRef.hostId === reference.hostId) {
      const manual = chosen === node.key;
      items.push({ id: "main-chat", label: te(manual ? "autoMainChat" : "setMainChat"),
        icon: manual ? "RotateCcw" : "MessageSquare",
        onPress: () => ctx.setMainChat(agentWsRef.key, manual ? null : node.key) });
    }
    if (ctx.focusedKey !== node.key) {
      items.unshift({ id: "focus-session", label: te("focusSession"), icon: "Focus", onPress: () => ctx.focusSession(node.key, agent.label) });
    }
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
    const workspace = node.separateWorkspace;
    if (workspace && !ctx.filtering && !ctx.focusedKey && !ctx.pinnedScope) {
      const name = workspaceInfo?.name || agentWsRef?.id || workspace;
      const chars = Array.from(name);
      const short = chars.length > 24 ? chars.slice(0, 23).join("") + "…" : name;
      items.push({
        id: "workspace-chats", label: te("groupChats"), icon: "ListTree", separatorBefore: true,
        description: te("groupChatsDescription", { name: short }),
        accessibilityHint: te("groupChatsDescription", { name }),
        onPress: () => ctx.setWorkspaceChats(workspace, false),
      });
    }
    items.push(...moveItems(dragTarget, ctx, t));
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
        label: t("archiveChat"),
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

  const detailLines = (
    <>
      {time ? <CardLine icon="Clock" p={p}>{te("sessionTimeDetail", { time: time.full })}</CardLine> : null}
      <CardProject projectKey={pinnedProject(node, depth, ctx)} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={node.separateWorkspace ? workspaceInfo?.branch : null} p={p} />
      <CardLine icon="Folder" p={p}>{agent.cwd}</CardLine>
      {node.panelWorkspace ? <CardTerminals workspaceKey={node.panelWorkspace} ctx={ctx} /> : null}
    </>
  );

  const showHoverPin =
    settings.hoverActions.includes("level-pin") && !archive.confirming && !rename.editing;
  const rowPin: RowPin = {
    global: false,
    trailing: true,
    level: pinned,
    showOnHover: showHoverPin,
    label: pinned ? te("unpinLevel") : te("pinLevel"),
    onPress: togglePin,
  };

  return (
    <>
    {modal}
    {rename.editing ? <RenameModal state={rename} p={p} /> : null}
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      pin={separate ? undefined : rowPin}
      contextOnly={node.contextOnly}
      label={t("openAgentRow", { name: agent.label })}
      hint={time ? te("sessionTimeDetail", { time: time.full }) : undefined}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) {
          if (ctx.openAgentRow) ctx.openAgentRow(reference);
          else ctx.beginNavigation().navigation.openAgent(reference);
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
      {(hovered, pinButton) => {
        const actions = hovered && !archive.confirming && !rename.editing;
        const title = (
          <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
            {agent.label}
            {node.sourceParent ? <SourceParent parentKey={node.sourceParent} ctx={ctx} /> : null}
          </Text>
        );
        const layout = settings.rowLayout;
        const project = pinnedProject(node, depth, ctx);
        return (
          <>
            {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
            {underHeader ? <Glyph name="MessageSquare" ctx={ctx} />
              : <ProviderMark provider={agent.provider} hostId={reference.hostId} p={ctx.p} />}
            {renderSessionContent({
              layout, g, p, title, time: time?.short === headerTime?.short ? undefined : time?.short, pinButton,
              status: bucket,
              branch: node.separateWorkspace && !worktree && badgeMode !== "hidden" ? workspaceInfo?.branch : null,
              terminals: node.panelWorkspace && terminals && (terminals.scripts.length || terminals.terminals.length)
                ? <TerminalChips workspaceKey={node.panelWorkspace} height={layout === "two-line" ? g.subLine : g.titleLine} ctx={ctx} />
                : null,
              actions: actions ? <HoverActions items={buildMenuItems()} depth={depth} ctx={ctx} /> : null,
              capsule: <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />,
              project: project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null,
              worktree: worktree && badge && badgeMode !== "hidden"
                ? { info: worktree, spec: badge, iconOnly: badgeMode === "icon" || !!lane?.joinAbove }
                : null,
              below: <BranchesBelow branches={branchesBelow} open={open} ctx={ctx} />,
            })}
          </>
        );
      }}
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
/** A promoted child keeps a reference to the conversation that started it. */
function SourceParent({ parentKey, ctx }: { parentKey: string; ctx: Ctx }) {
  const parent = ctx.agentRefs.get(parentKey);
  const title = useAgent(parent ?? parentKey, (a) => a.title ?? a.provider);
  return title ? <Text style={{ color: ctx.p.muted, fontSize: ctx.g.subFontSize }}>  ↳ {title}</Text> : null;
}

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
  const { t } = useTranslation(sidebarText);
  const reference = projectKey ? ctx.projectRefs.get(projectKey) : undefined;
  if (reference) return <CardLine icon="Box" p={ctx.p}><ProjectName reference={reference} /></CardLine>;
  if (projectKey && isNoProjectKey(projectKey)) return <CardLine icon="Box" p={ctx.p}>{t("noProject")}</CardLine>;
  return null;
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
