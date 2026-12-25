// One node of the tree with the rows under it, and its copy in the pinned section.
import { memo, useCallback, useLayoutEffect, useMemo } from "react";
import { closedGroupKey, type ClosedPartition } from "../../shared/closed-sessions";
import type { CappedSessionsResult } from "../../shared/sidebar-logic";
import { type TreeNode } from "../../shared/tree";
import { sessionBand } from "../../shared/workspace-chats";
import { capEntries, entryTrails, isWaitingEntry, runningOpenByDefault, type RunningEntry } from "../../shared/running-items";
import { createKeyedStore, useKeyed, EMPTY_KEYED_STORE, type MutableKeyedStore } from "../keyed-store";
import {
  type Trail,
  EMPTY_LAST_TRAIL,
  NO_NODES,
  TrailContext,
  DragTargetContext,
  type Ctx,
  type DragTarget,
  PINNED_GROUP,
  type RunningBadge,
} from "./context";
import { DragItem } from "./row";
import { rowBandGroup } from "../sidebar/drag-channels";
import { WorkspaceLink } from "./workspace-links";
import { WorkspacePanels } from "./workspace-tab-rows";
import { ClosedGroupRow } from "./closed-group-row";
import { SessionBatchRow } from "./batch-row";
import { runningFoldKeys, useRunning, RunningRow, RunningMoreRow } from "./running";
import { WorkspaceRow, AgentRow } from "./session-rows";
import { NO_TERMINAL_ITEMS } from "./terminal-rows";

interface MainWork {
  readonly key: string;
  readonly entries: MutableKeyedStore<readonly RunningEntry[]>;
}

function MainWorkBridge({ target, entries }: { target: MainWork; entries: readonly RunningEntry[] }) {
  useLayoutEffect(() => {
    target.entries.setMap(new Map([[target.key, entries]]));
  }, [target, entries]);
  useLayoutEffect(() => () => target.entries.setMap(new Map()), [target]);
  return null;
}

export const Node = memo(function Node({
  node,
  group,
  depth,
  trailContinues,
  trailLast,
  pinDrag,
  mainWork,
  ctx,
}: {
  node: TreeNode;
  /** The sibling list it belongs to: its parent's key, or its project's for a top row. */
  group: string;
  depth: number;
  trailContinues: readonly boolean[];
  trailLast: boolean;
  pinDrag?: PinDrag;
  mainWork?: MainWork;
  ctx: Ctx;
}) {
  const hasChildren = node.children.length > 0 || !!node.linkedWorkspaces?.length;
  const open = useKeyed(ctx.nodeOpen, hasChildren ? node.key : "") === true;
  const activeChildKey = useKeyed(ctx.activeNodeChild, hasChildren && !open ? node.key : "") ?? null;
  const grouped = node.kind === "workspace" && node.primaryAgentKey;
  const partition = useKeyed(ctx.closedPartitions, (open || grouped) && !ctx.filtering ? node.key : "");
  const hasClosed = open && !!partition?.closed.length;
  const mergedMain = partition?.mergedMain;
  const rawVisibleChildren = open
    ? (partition?.regular ?? node.children)
    : node.kind === "agent" && hasChildren && ctx.settings.keepActiveVisibleWhenCollapsed && activeChildKey !== null
      ? node.children.filter((child) => child.key === activeChildKey)
      : NO_NODES;
  // Fold, page and group keys follow the node. A pinned copy reads the same entries.
  const childBatchKey = `node:${node.key}`;
  const cappedChildren = useKeyed(ctx.groupCaps, open && hasChildren ? childBatchKey : "") ?? null;
  const visibleChildren = cappedChildren?.visible ?? rawVisibleChildren;
  const hasVisibleChildren = visibleChildren.length > 0;
  const mainVisible = open && node.kind === "workspace" && !!node.primaryAgentKey &&
    visibleChildren.some(child => child.key === node.primaryAgentKey);
  const lane = useKeyed(ctx.lanes, node.key) ?? null;
  const trail = useMemo<Trail>(() => ({ continues: trailContinues, last: trailLast }), [trailContinues, trailLast]);
  const childContinues = useMemo(() => [...trailContinues, !trailLast], [trailContinues, trailLast]);
  // Pinned rows, the primary chat and the others are separate bands of one sibling list.
  const levelPinned = useKeyed(ctx.levelPinned, pinDrag ? "" : node.key) === true;
  const band = sessionBand(node, levelPinned);
  const target = useMemo(() => pinDrag?.target ?? { group: rowBandGroup(group, band), key: node.key },
    [pinDrag, group, band, node.key]);
  // Dragging the header moves its entire pin. Children keep their workspace sibling list.
  const rowCtx = useMemo(() => pinDrag ? {
    ...ctx, register: pinDrag.ctx.register, pressed: pinDrag.ctx.pressed, dragItems: pinDrag.ctx.dragItems,
  } : ctx, [pinDrag, ctx]);
  // A separately listed main chat owns its live subscription while mounted.
  // Share its entries with this copy of the title, even when the chat is nested.
  const listedMain = grouped && !mergedMain && !ctx.filtering ? grouped : undefined;
  const shared = useMemo<MainWork | undefined>(() => open && listedMain
    ? { key: listedMain, entries: createKeyedStore() } : undefined, [open, listedMain]);
  const visibleWork = useKeyed(shared?.entries ?? EMPTY_KEYED_STORE, shared?.key ?? "");
  const hiddenMain = mainVisible || visibleWork ? undefined : listedMain;
  const agentKey = node.kind === "agent" ? node.key : node.agentKey ?? mergedMain ?? hiddenMain;
  const runningRef = agentKey && !node.contextOnly ? ctx.agentRefs.get(agentKey) : undefined;
  const live = useRunning(runningRef ?? null, ctx);
  const running = visibleWork ?? live;
  const counts = useMemo(() => {
    let active = 0;
    let failedCount = 0;
    let scheduledCount = 0;
    for (const entry of running) {
      if (entry.type === "background" && entry.item.kind === "heartbeat") scheduledCount++;
      else if (entry.type === "subagent" && entry.subagent.status === "failed") failedCount++;
      else if (!isWaitingEntry(entry)) active++;
    }
    return { active, failedCount, scheduledCount };
  }, [running]);
  const panelOwner = node.kind === "workspace" ? node.key : node.panelWorkspace ?? "";
  const workspaceKey = ctx.settings.terminalDisplay === "rows" ? panelOwner : "";
  const workspaceTerminals = useKeyed(ctx.workspaceTerminals, workspaceKey);
  const terminalItems = useMemo(
    () =>
      workspaceTerminals && (workspaceTerminals.scripts.length > 0 || workspaceTerminals.terminals.length > 0)
        ? [
            ...workspaceTerminals.scripts.map((ref) => ({ ref, isScript: true })),
            ...workspaceTerminals.terminals.map((ref) => ({ ref, isScript: false })),
          ]
        : NO_TERMINAL_ITEMS,
    [workspaceTerminals],
  );
  const terminalRowCount = terminalItems.length;
  const tabs = useKeyed(ctx.workspaceTabs, ctx.filtering ? "" : panelOwner);
  const tabCount = tabs?.items.length ?? 0;
  const ownItemCount = running.length + terminalRowCount;
  // A row with nested sessions folds its running work and workspace terminals with them.
  // A row without folds them on its own: open by default while something works or a terminal is
  // open, folded when it only waits (a heartbeat).
  const runningKeys = runningFoldKeys(node.key);
  const ownDefaultOpen = runningOpenByDefault(running) || terminalRowCount > 0 || tabCount > 0;
  const ownWatchKey = (ownItemCount > 0 || tabCount > 0) && !hasChildren ? (ownDefaultOpen ? runningKeys.closed : runningKeys.opened) : "";
  const ownGroupFlag = useKeyed(ctx.groupOpen, ownWatchKey) === true;
  const ownOpen = ownDefaultOpen ? !ownGroupFlag : ownGroupFlag;
  const toggleOwn = useCallback(
    () => ctx.toggleGroup(ownDefaultOpen ? runningKeys.closed : runningKeys.opened),
    [ctx, ownDefaultOpen, runningKeys.closed, runningKeys.opened],
  );
  const focusedEntryKey = useKeyed(ctx.focusedSubagentEntry, runningRef?.key ?? "") ?? null;
  const holdsFocusedSubagent = focusedEntryKey !== null;
  const keepFocusedSubagentOpen = holdsFocusedSubagent && ctx.settings.keepActiveVisibleWhenCollapsed;
  // A sleeping heartbeat stays on the title calendar, with its detail action intact.
  const expanded = hasChildren ? open : ownOpen;
  const rows = useMemo(() => {
    if (listedMain || (!expanded && !keepFocusedSubagentOpen)) return [];
    return mergedMain && counts.scheduledCount
      ? running.filter(entry => entry.key === focusedEntryKey || entry.type !== "background" || entry.item.kind !== "heartbeat")
      : running;
  }, [listedMain, expanded, keepFocusedSubagentOpen, mergedMain, counts.scheduledCount, running, focusedEntryKey]);
  const runningShown = rows.length > 0;
  const panelGroup = expanded && (terminalRowCount || tabCount) ? `panels:${panelOwner}` : "";
  const panelsOpen = useKeyed(ctx.groupOpen, panelGroup) === true;
  const focusedTerminalId = useKeyed(ctx.focusedTerminal, panelsOpen && terminalRowCount ? workspaceKey : "");
  const activeWorkspace = useKeyed(ctx.activeRow, panelsOpen && tabs?.focusedTabId ? panelOwner : "");
  const focusedTabId = activeWorkspace ? tabs?.focusedTabId ?? undefined : undefined;
  const runningAll = rows.length > ctx.settings.maxRunningRows ? `run-all:${node.key}` : "";
  const showAllRunning = useKeyed(ctx.listPages, runningAll) === 1;
  const capped = showAllRunning
    ? { visible: rows, hidden: 0 }
    : capEntries(rows, ctx.settings.maxRunningRows, focusedEntryKey);
  const hasPanels = !!panelGroup;
  const hasRowsAfterRunning = hasVisibleChildren || hasPanels || hasClosed;
  const runningTrails = runningShown
    ? entryTrails(capped.visible, capped.hidden > 0 || hasRowsAfterRunning)
    : [];
  const runningBadge = useMemo<RunningBadge | null>(() => {
    if (!ownItemCount && !tabCount) return null;
    return {
      count: ownItemCount, tabCount, entries: running, terminals: terminalItems,
      ...counts, open: hasChildren ? open : runningShown || hasPanels,
      toggle: hasChildren ? () => ctx.toggleNode(node.key, true) : toggleOwn,
    };
  }, [counts, ownItemCount, tabCount, hasPanels, running, terminalItems, runningShown, hasChildren, open, toggleOwn, ctx, node.key]);
  // The row and everything under it move as one.
  return (
    <DragItem target={target} inset={ctx.g.slotX(depth) - 6} ctx={rowCtx}>
      {mainWork?.key === node.key ? <MainWorkBridge target={mainWork} entries={running} /> : null}
      <TrailContext.Provider value={trail}>
        <DragTargetContext.Provider value={target}>
          {node.kind === "workspace" ? (
            <WorkspaceRow node={node} depth={depth} open={open} mainVisible={mainVisible || !!visibleWork} mergedMain={mergedMain}
              panelFocused={!!focusedTabId || !!focusedTerminalId} lane={lane} runningBadge={runningBadge} dragTarget={target} ctx={rowCtx} />
          ) : (
            <AgentRow node={node} depth={depth} open={open} lane={lane} runningBadge={runningBadge} dragTarget={target} ctx={rowCtx} />
          )}
        </DragTargetContext.Provider>
      </TrailContext.Provider>
      {runningShown && runningRef
        ? capped.visible.map((entry, i) => (
            <TrailContext.Provider
              key={entry.key}
              value={{ continues: [...childContinues, ...runningTrails[i].continues], last: runningTrails[i].last }}
            >
              <RunningRow entry={entry} parent={runningRef} depth={depth + 1 + entry.depth} ctx={ctx} />
            </TrailContext.Provider>
          ))
        : null}
      {runningShown && capped.hidden > 0 ? (
        <TrailContext.Provider value={{ continues: childContinues, last: !hasRowsAfterRunning }}>
          <RunningMoreRow hidden={capped.hidden} depth={depth + 1} onPress={() => ctx.setListPage(runningAll, 1)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {hasVisibleChildren ? (
        <ChildRows
          nodes={rawVisibleChildren}
          mainWork={shared ?? mainWork}
          capped={cappedChildren}
          batchKey={childBatchKey}
          group={node.key}
          depth={depth + 1}
          continues={childContinues}
          last={!hasClosed && !hasPanels}
          ctx={ctx}
        />
      ) : null}
      {hasPanels ? (
        <WorkspacePanels workspaceKey={panelOwner} group={panelGroup} open={panelsOpen}
          terminals={terminalItems} tabs={tabs?.items ?? []} depth={depth + 1}
          focusedTerminalId={focusedTerminalId} focusedTabId={focusedTabId}
          continues={childContinues} last={!hasClosed} ctx={ctx} />
      ) : null}
      {hasClosed ? (
        <ClosedGroup parentKey={node.key} partition={partition} depth={depth + 1} continues={childContinues} ctx={ctx} />
      ) : null}
    </DragItem>
  );
});

interface ChildListProps {
  depth: number;
  continues: readonly boolean[];
  ctx: Ctx;
}

/** Regular and Closed children use the same batching and connector geometry, each with its own limit. */
const ChildRows = memo(function ChildRows({
  nodes, capped, batchKey, group, depth, continues, last, mainWork, ctx,
}: ChildListProps & {
  nodes: readonly TreeNode[];
  mainWork?: MainWork;
  capped: CappedSessionsResult | null;
  batchKey: string;
  group: string;
  last: boolean;
}) {
  const visible = capped?.visible ?? nodes;
  const hasBatch = capped && (capped.hiddenCount > 0 || capped.canCollapse);
  return (
    <>
      {visible.map((child, i) => {
        const trailLast = last && i === visible.length - 1 && !hasBatch;
        if (child.kind === "workspace" && child.shortcut) {
          const ref = ctx.workspaceRefs.get(child.key);
          return ref ? (
            <TrailContext.Provider key={child.key} value={{ continues, last: trailLast }}>
              <WorkspaceLink reference={ref} depth={depth} ctx={ctx} />
            </TrailContext.Provider>
          ) : null;
        }
        return <Node
          key={child.key}
          node={child}
          mainWork={mainWork}
          group={group}
          depth={depth}
          trailContinues={continues}
          trailLast={trailLast}
          ctx={ctx}
        />;
      })}
      {hasBatch ? (
        <TrailContext.Provider value={{ continues, last }}>
          <SessionBatchRow
            hiddenCount={capped.hiddenCount}
            canCollapse={capped.canCollapse}
            hiddenStatus={capped.hiddenStatus}
            depth={depth}
            onExpand={() => ctx.expandGroupBatch(batchKey, nodes, new Set(visible.map((n) => n.key)))}
            onCollapse={() => ctx.collapseGroupBatch(batchKey)}
            ctx={ctx}
          />
        </TrailContext.Provider>
      ) : null}
    </>
  );
});

const ClosedGroup = memo(function ClosedGroup({
  parentKey, partition, depth, continues, ctx,
}: ChildListProps & { parentKey: string; partition: ClosedPartition }) {
  const groupKey = closedGroupKey(parentKey);
  const open = useKeyed(ctx.groupOpen, groupKey) === true;
  const capped = useKeyed(ctx.groupCaps, open ? groupKey : "");
  const childContinues = useMemo(() => [...continues, false], [continues]);
  // A synthetic group has no saved drag order. Its rows still register for navigation and selection.
  const closedCtx = useMemo(
    () => open ? {
      ...ctx,
      inClosedGroup: true,
      canDragSessions: false,
      pressed: ctx.canDragSessions ? () => {} : ctx.pressed,
    } : ctx,
    [ctx, open],
  );
  return (
    <>
      <TrailContext.Provider value={{ continues, last: true }}>
        <ClosedGroupRow parentKey={parentKey} groupKey={groupKey} partition={partition} depth={depth} open={open} ctx={ctx} />
      </TrailContext.Provider>
      {open && capped ? (
        <ChildRows
          nodes={partition.closed}
          capped={capped}
          group={groupKey}
          batchKey={groupKey}
          depth={depth + 1}
          continues={childContinues}
          last
          ctx={closedCtx}
        />
      ) : null}
    </>
  );
});

export interface PinDrag { target: DragTarget; ctx: Ctx }

/** A pinned row from the tree, with the rows under it, in the pinned section (see `pinnedCtx`). */
export function PinnedTreeRow({ node, ctx, pinDrag }: { node: TreeNode; ctx: Ctx; pinDrag?: PinDrag }) {
  // When both pin scopes are set, the copy under the project owns child drag targets.
  // The top header still reorders through pinDrag and never shares its sibling list.
  const mirrored = useKeyed(ctx.levelPinned, ctx.settings.pinnedLeaveProject ? node.key : "");
  const memberCtx = useMemo(() => mirrored ? {
    ...ctx, dragItems: EMPTY_KEYED_STORE, canDragSessions: false, register: () => {}, pressed: () => {},
  } : ctx, [ctx, mirrored]);
  return (
    <Node
      node={node}
      group={PINNED_GROUP}
      pinDrag={pinDrag}
      depth={0}
      trailContinues={EMPTY_LAST_TRAIL.continues}
      trailLast
      ctx={memberCtx}
    />
  );
}
