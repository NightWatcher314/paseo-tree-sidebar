// One node of the tree with the rows under it, and its copy in the pinned section.
import { memo, useCallback, useMemo, useState } from "react";
import { closedGroupKey, type ClosedPartition } from "../../shared/closed-sessions";
import type { CappedSessionsResult } from "../../shared/sidebar-logic";
import { type TreeNode } from "../../shared/tree";
import { capEntries, entryTrails, isWaitingEntry, runningOpenByDefault } from "../../shared/running-items";
import { useKeyed } from "../keyed-store";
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
import { ClosedGroupRow } from "./closed-group-row";
import { SessionBatchRow } from "./batch-row";
import { runningFoldKeys, useRunning, RunningRow, RunningMoreRow } from "./running";
import { WorkspaceRow, AgentRow } from "./session-rows";
import { NO_TERMINAL_ITEMS, TerminalMoreRow, TerminalRow } from "./terminal-rows";

/** `place`: the workspace the parent row lives in, so a row names its own only when it differs. */
export const Node = memo(function Node({
  node,
  group,
  depth,
  place,
  trailContinues,
  trailLast,
  pinDrag,
  ctx,
}: {
  node: TreeNode;
  /** The group it is dragged in: its parent's key, or its project's for a top row. */
  group: string;
  depth: number;
  place: string | null;
  trailContinues: readonly boolean[];
  trailLast: boolean;
  pinDrag?: PinDrag;
  ctx: Ctx;
}) {
  const hasChildren = node.children.length > 0;
  const open = useKeyed(ctx.nodeOpen, hasChildren ? node.key : "") === true;
  const activeChildKey = useKeyed(ctx.activeNodeChild, hasChildren && !open ? node.key : "") ?? null;
  const partition = useKeyed(ctx.closedPartitions, open && !ctx.filtering ? node.key : "");
  const rawVisibleChildren = open
    ? (partition?.regular ?? node.children)
    : hasChildren && ctx.settings.keepActiveVisibleWhenCollapsed && activeChildKey !== null
      ? node.children.filter((child) => child.key === activeChildKey)
      : NO_NODES;
  const childBatchKey = `${ctx.pinnedScope ? "pin:" : ""}node:${node.key}`;
  const cappedChildren = useKeyed(ctx.groupCaps, open && hasChildren ? childBatchKey : "") ?? null;
  const hasVisibleChildren = (cappedChildren?.visible ?? rawVisibleChildren).length > 0;
  const lane = useKeyed(ctx.lanes, node.key) ?? null;
  const here = node.kind === "workspace" ? node.key : (ctx.agentWorkspace.get(node.key) ?? place);
  const trail = useMemo<Trail>(() => ({ continues: trailContinues, last: trailLast }), [trailContinues, trailLast]);
  const childContinues = useMemo(() => [...trailContinues, !trailLast], [trailContinues, trailLast]);
  const target = useMemo(() => pinDrag?.target ?? { group, key: node.key }, [pinDrag, group, node.key]);
  // Only this pin's own header initiates dragging. Children keep the inert pinned context.
  const rowCtx = useMemo(() => pinDrag ? {
    ...ctx, register: pinDrag.ctx.register, pressed: pinDrag.ctx.pressed, dragItems: pinDrag.ctx.dragItems,
  } : ctx, [pinDrag, ctx]);
  const runningRef = node.kind === "agent" ? ctx.agentRefs.get(node.key) : node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const running = useRunning(runningRef ?? null, ctx);
  const [showAllRunning, setShowAllRunning] = useState(false);
  const [showAllTerminals, setShowAllTerminals] = useState(false);
  const ownedWorkspaceKey =
    node.kind === "workspace"
      ? node.key
      : node.ownsWorkspace && here !== null && here !== place
        ? here
        : null;
  const terminalRowsEnabled = ctx.settings.terminalDisplay === "rows" && ownedWorkspaceKey !== null;
  const workspaceTerminals = useKeyed(ctx.workspaceTerminals, terminalRowsEnabled ? ownedWorkspaceKey : "");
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
  const terminalRowCount = terminalRowsEnabled ? terminalItems.length : 0;
  const ownItemCount = running.length + terminalRowCount;
  // A row with nested sessions folds its running work and workspace terminals with them.
  // A row without folds them on its own: open by default while something works or a terminal is
  // open, folded when it only waits (a heartbeat).
  const runningKeys = runningFoldKeys(node.key, ctx.pinnedScope);
  const ownDefaultOpen = runningOpenByDefault(running) || terminalRowCount > 0;
  const ownWatchKey = ownItemCount > 0 && !hasChildren ? (ownDefaultOpen ? runningKeys.closed : runningKeys.opened) : "";
  const ownGroupFlag = useKeyed(ctx.groupOpen, ownWatchKey) === true;
  const ownOpen = ownDefaultOpen ? !ownGroupFlag : ownGroupFlag;
  const toggleOwn = useCallback(
    () => ctx.toggleGroup(ownDefaultOpen ? runningKeys.closed : runningKeys.opened),
    [ctx, ownDefaultOpen, runningKeys.closed, runningKeys.opened],
  );
  const focusedEntryKey = useKeyed(ctx.focusedSubagentEntry, runningRef?.key ?? "") ?? null;
  const holdsFocusedSubagent = focusedEntryKey !== null;
  const keepFocusedSubagentOpen = holdsFocusedSubagent && ctx.settings.keepActiveVisibleWhenCollapsed;
  const runningShown = running.length > 0 && ((hasChildren ? open : ownOpen) || keepFocusedSubagentOpen);
  const terminalsShown = terminalRowCount > 0 && (hasChildren ? open : ownOpen);
  const terminalCap = ctx.settings.maxRunningRows;
  const visibleTerminals =
    !terminalsShown
      ? NO_TERMINAL_ITEMS
      : showAllTerminals || terminalItems.length <= terminalCap + 1
        ? terminalItems
        : terminalItems.slice(0, terminalCap);
  const hiddenTerminals = terminalsShown ? Math.max(0, terminalItems.length - visibleTerminals.length) : 0;
  const capped = showAllRunning
    ? { visible: running, hidden: 0 }
    : capEntries(running, ctx.settings.maxRunningRows, focusedEntryKey);
  const hasRowsAfterTerminals = hasVisibleChildren || !!partition;
  const hasRowsAfterRunning = visibleTerminals.length > 0 || hasRowsAfterTerminals;
  const runningTrails = runningShown
    ? entryTrails(capped.visible, capped.hidden > 0 || hasRowsAfterRunning)
    : [];
  const runningBadge = useMemo<RunningBadge | null>(
    () =>
      ownItemCount > 0
        ? {
            count: ownItemCount,
            entries: running,
            terminals: terminalItems,
            active: running.filter((e) => !isWaitingEntry(e) && !(e.type === "subagent" && e.subagent.status === "failed")).length,
            failedCount: running.filter((e) => e.type === "subagent" && e.subagent.status === "failed").length,
            open: runningShown || terminalsShown,
            toggle: hasChildren ? () => ctx.toggleNode(node.key, true) : toggleOwn,
          }
        : null,
    [ownItemCount, running, terminalItems, runningShown, terminalsShown, hasChildren, toggleOwn, ctx, node.key],
  );
  // The row and everything under it move as one.
  return (
    <DragItem target={target} inset={ctx.g.slotX(depth) - 6} ctx={rowCtx}>
      <TrailContext.Provider value={trail}>
        <DragTargetContext.Provider value={target}>
          {node.kind === "workspace" ? (
            <WorkspaceRow node={node} depth={depth} open={open} lane={lane} runningBadge={runningBadge} ctx={rowCtx} />
          ) : (
            <AgentRow node={node} depth={depth} open={open} away={here !== place ? here : null} lane={lane} runningBadge={runningBadge} ctx={rowCtx} />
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
          <RunningMoreRow hidden={capped.hidden} depth={depth + 1} onPress={() => setShowAllRunning(true)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {terminalsShown
        ? visibleTerminals.map((item, i) => (
            <TrailContext.Provider
              key={`term:${item.ref.key}`}
              value={{
                continues: childContinues,
                last: i === visibleTerminals.length - 1 && hiddenTerminals === 0 && !hasRowsAfterTerminals,
              }}
            >
              <TerminalRow item={item} depth={depth + 1} ctx={ctx} />
            </TrailContext.Provider>
          ))
        : null}
      {terminalsShown && hiddenTerminals > 0 ? (
        <TrailContext.Provider value={{ continues: childContinues, last: !hasRowsAfterTerminals }}>
          <TerminalMoreRow hidden={hiddenTerminals} depth={depth + 1} onPress={() => setShowAllTerminals(true)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {hasVisibleChildren ? (
        <ChildRows
          nodes={rawVisibleChildren}
          capped={cappedChildren}
          batchKey={childBatchKey}
          group={node.key}
          depth={depth + 1}
          place={here}
          continues={childContinues}
          last={!partition}
          ctx={ctx}
        />
      ) : null}
      {partition ? (
        <ClosedGroup parentKey={node.key} partition={partition} depth={depth + 1} place={here} continues={childContinues} ctx={ctx} />
      ) : null}
    </DragItem>
  );
});

interface ChildListProps {
  depth: number;
  place: string | null;
  continues: readonly boolean[];
  ctx: Ctx;
}

/** Both lists use the same batching and connector geometry, with independent limits. */
const ChildRows = memo(function ChildRows({
  nodes, capped, batchKey, group, depth, place, continues, last, ctx,
}: ChildListProps & {
  nodes: readonly TreeNode[];
  capped: CappedSessionsResult | null;
  batchKey: string;
  group: string;
  last: boolean;
}) {
  const visible = capped?.visible ?? nodes;
  const hasBatch = capped && (capped.hiddenCount > 0 || capped.canCollapse);
  return (
    <>
      {visible.map((child, i) => (
        <Node
          key={child.key}
          node={child}
          group={group}
          depth={depth}
          place={place}
          trailContinues={continues}
          trailLast={last && i === visible.length - 1 && !hasBatch}
          ctx={ctx}
        />
      ))}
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
  parentKey, partition, depth, place, continues, ctx,
}: ChildListProps & { parentKey: string; partition: ClosedPartition }) {
  const groupKey = closedGroupKey(parentKey, ctx.pinnedScope);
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
          place={place}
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
  return (
    <Node
      node={node}
      group={PINNED_GROUP}
      pinDrag={pinDrag}
      depth={0}
      place={null}
      trailContinues={EMPTY_LAST_TRAIL.continues}
      trailLast
      ctx={ctx}
    />
  );
}
