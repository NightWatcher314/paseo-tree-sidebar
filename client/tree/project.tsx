// A project block: its header and menu, its rows, pointer rows and the folded groups at its end.
import { memo, useContext, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useHosts, useProject, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { type ProjectTree, type TreeNode } from "../../shared/tree";
import { visibleRootsForProject } from "../../shared/sidebar-logic";
import { StatusMark } from "../marks";
import type { Bucket } from "../look";
import { chatText } from "../chat-strings";
import { DeleteProjectModal, HideProjectModal, useDeleteProject, useHideProject } from "../hide-project";
import { MoveButton } from "../project-order";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import {
  EMPTY_LAST_TRAIL,
  TrailContext,
  DragTargetContext,
  type Ctx,
  NO_POINTERS,
  NO_NODES,
  IDLE_CONTINUES,
  EMPTY_MID_TRAIL,
} from "./context";
import { DragItem, Row, titleStyle, Glyph, useDragSource } from "./row";
import { ArchiveButton } from "../archive";
import { Node } from "./node";
import { PointerRow } from "./pointer";

/** The head of one host's section, shown when more than one host is configured. */
export const HostHeader = memo(function HostHeader({ hostId, first, ctx }: { hostId: string; first: boolean; ctx: Ctx }) {
  const status = useHosts().find((h) => h.serverId === hostId)?.status;
  const label = ctx.hostLabel(hostId) ?? hostId;
  const { p, g } = ctx;
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 8,
        paddingRight: 8,
        marginTop: first ? 6 : g.projectBlockGap,
        marginBottom: 4,
        opacity: status === "online" ? 1 : 0.6,
      }}
    >
      <Icon name="Server" size={12} color={p.muted} />
      <Text numberOfLines={1} selectable={false} style={{ flex: 1, color: p.muted, fontSize: 11, fontWeight: "600", letterSpacing: 0.4 }}>
        {label}
      </Text>
    </View>
  );
});

/** A project: its header, then its rows on the indented rail; an empty project offers a new chat. */
export const ProjectBlock = memo(function ProjectBlock({ project, ctx }: { project: ProjectTree & { readonly movedOut?: number }; ctx: Ctx }) {
  const ref = ctx.projectRefs.get(project.projectKey);
  // While reordering only the headers show, so the whole list fits and moves read clearly.
  const open = !ctx.reordering && ctx.isProjectOpen(project.projectKey);
  const { p, g } = ctx;
  const { t } = useTranslation(sidebarText);
  const pointers = !ctx.reordering && open ? (project.pointers ?? NO_POINTERS) : NO_POINTERS;
  const chat = ctx.isChatProject(project.projectKey);
  // General's empty workspaces are chats never started (each new chat opens one): not worth a row.
  const idle = !ctx.reordering && open && !chat ? (project.idle ?? NO_NODES) : NO_NODES;
  // Rows moved to the pinned section still belong here: the project is not empty for them.
  const empty = project.roots.length === 0 && (project.pointers?.length ?? 0) === 0 && !project.movedOut;
  const shownRoots = ctx.reordering
    ? NO_NODES
    : visibleRootsForProject(project, open, ctx.activePath, ctx.settings.keepActiveVisibleWhenCollapsed);
  // One "Inactive" group at the end of the project: sessions quiet for `olderAfterDays` (General
  // only by default; never the open one or one pinned in its level), then empty workspaces.
  const isOlder = (node: TreeNode) => {
    return ctx.isOlderRoot(node.key) && node.key !== ctx.activePath.activeNodeKey && !ctx.activePath.ancestorNodes.has(node.key) && !ctx.isLevelPinned(node.key);
  };
  const older = open ? shownRoots.filter(isOlder) : NO_NODES;
  const visibleRoots = older.length > 0 ? shownRoots.filter((node) => !isOlder(node)) : shownRoots;
  const inactive = older.length > 0 && idle.length > 0 ? [...older, ...idle] : older.length > 0 ? older : idle;
  // The key the idle-workspaces group used, so a group someone opened stays open.
  const inactiveKey = `idle:${project.projectKey}`;
  const inactiveOpen = ctx.isGroupOpen(inactiveKey);
  const hasVisibleBody = visibleRoots.length > 0 || pointers.length > 0 || inactive.length > 0 || (open && empty);
  const projectsGroup = ctx.projectsGroup(project.projectKey);
  const target = useMemo(() => ({ group: projectsGroup, key: project.projectKey }), [projectsGroup, project.projectKey]);
  const group = ctx.rootGroup(project.projectKey);
  const groupedManual = ctx.settings.groupByWorkspace && ctx.canDragSessions;
  // These rows can move within their visible section. Level pins stay above the other rows.
  const workspaceOrder = (nodes: readonly TreeNode[]) => ({
    projectKey: project.projectKey,
    keys: nodes.map((node) => node.key),
  });
  const levelPinned = groupedManual ? workspaceOrder(visibleRoots.filter((node) => ctx.isLevelPinned(node.key))) : undefined;
  const unpinned = groupedManual ? workspaceOrder(visibleRoots.filter((node) => !ctx.isLevelPinned(node.key))) : undefined;
  const inactiveOrder = groupedManual ? workspaceOrder(inactive) : undefined;
  const projectPending = useKeyed(ctx.projectPendingPermissions, project.projectKey) ?? false;
  const hasPendingPermission = !open && projectPending;
  if (!ref) return null;
  return (
    <DragItem target={target} inset={0} paddingBottom={hasVisibleBody ? g.projectBlockGap : 2} ctx={ctx}>
      <DragTargetContext.Provider value={target}>
        <ProjectRow reference={ref} open={open} hasPendingPermission={hasPendingPermission} ctx={ctx} />
      </DragTargetContext.Provider>
      {hasVisibleBody ? (
        // The project's line leaves its chevron and runs down to the first row.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: g.x0 - 0.5,
            // From just under the chevron (centred in the header) to the first row's top.
            top: g.rowMinHeight / 2 + 8,
            height: Math.max(0, g.rowMinHeight / 2 - 8 + g.projectGapBelow + 2),
            width: 1,
            backgroundColor: p.guide,
          }}
        />
      ) : null}
      {open && empty ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <StartChatRow reference={ref} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {visibleRoots.map((node, i) => {
        const levelPin = groupedManual && ctx.isLevelPinned(node.key);
        return (
          <Node
            key={node.key}
            node={node}
            group={levelPin ? `${group}\u0000level-pinned` : group}
            depth={0}
            place={null}
            trailContinues={EMPTY_LAST_TRAIL.continues}
            trailLast={i === visibleRoots.length - 1 && pointers.length === 0 && inactive.length === 0}
            workspaceOrder={levelPin ? levelPinned : unpinned}
            ctx={ctx}
          />
        );
      })}
      {pointers.map((pointer, i) => (
        <TrailContext.Provider key={pointer.key} value={i === pointers.length - 1 && inactive.length === 0 ? EMPTY_LAST_TRAIL : EMPTY_MID_TRAIL}>
          <PointerRow pointer={pointer} scope={project.projectKey} ctx={ctx} />
        </TrailContext.Provider>
      ))}
      {inactive.length > 0 ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <FoldGroupRow
            label={t("inactiveGroup", { n: inactive.length })}
            open={inactiveOpen}
            onPress={() => ctx.toggleGroup(inactiveKey)}
            onArchiveAll={() => {
              // The rows register what archiving them takes only once drawn.
              if (!inactiveOpen) ctx.toggleGroup(inactiveKey);
              ctx.archiveRows(inactive.map((node) => node.key));
            }}
            ctx={ctx}
          />
        </TrailContext.Provider>
      ) : null}
      {inactive.length > 0 && inactiveOpen
        ? inactive.map((node, i) => (
            <Node
              key={node.key}
              node={node}
              group={inactiveKey}
              depth={1}
              place={null}
              trailContinues={IDLE_CONTINUES}
              trailLast={i === inactive.length - 1}
              workspaceOrder={inactiveOrder}
              ctx={ctx}
            />
          ))
        : null}
    </DragItem>
  );
});

function markReadItem(unread: readonly string[], ctx: Ctx, t: (key: "markReadBelow", options: { n: number }) => string): ContextMenuItem[] {
  return unread.length === 0
    ? []
    : [{ id: "mark-read", label: t("markReadBelow", { n: unread.length }), icon: "CheckCheck", onPress: () => ctx.markRead(unread) }];
}

/** The project's "Inactive" group, closed by default: quiet sessions and empty workspaces. Its
 *  archive button (on hover, or the menu) archives the whole group after the batch dialog. */
export function FoldGroupRow({
  label,
  open,
  onPress,
  onArchiveAll,
  ctx,
}: {
  label: string;
  open: boolean;
  onPress(): void;
  onArchiveAll?: () => void;
  ctx: Ctx;
}) {
  const { p } = ctx;
  const { t } = useTranslation(sidebarText);
  const menu = (): ContextMenuItem[] =>
    onArchiveAll ? [{ id: "archive-all", label: t("inactiveArchiveAll"), icon: "Archive", danger: true, onPress: onArchiveAll }] : [];
  const usable = onArchiveAll && !ctx.reordering;
  return (
    <Row
      depth={0}
      active={false}
      label={label}
      onPress={onPress}
      onLongPress={usable ? () => ctx.openContextMenu(label, 16, 16, menu()) : undefined}
      onContextMenu={usable ? (x, y) => ctx.openContextMenu(label, x, y, menu()) : undefined}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <Glyph name={open ? "ChevronDown" : "ChevronRight"} ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {label}
          </Text>
          {usable && hovered ? <ArchiveButton onPress={ctx.guard(onArchiveAll)} label={t("inactiveArchiveAll")} p={p} /> : null}
        </>
      )}
    </Row>
  );
}

/** The one row of a project with no sessions: opens Paseo's new workspace screen for it. */
export function StartChatRow({ reference, ctx }: { reference: ProjectRef; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  return (
    <Row depth={0} active={false} label={t("startChat")} onPress={() => ctx.view.navigation.openProject(reference)} ctx={ctx}>
      {(hovered) => (
        <>
          <Glyph name="SquarePen" ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {t("startChat")}
          </Text>
        </>
      )}
    </Row>
  );
}

/** Project header: a chevron where Paseo draws the project tile, then the muted name. The
 *  project's connector line starts under the chevron. */
export const ProjectRow = memo(function ProjectRow({
  reference,
  open,
  hasPendingPermission,
  ctx,
}: {
  reference: ProjectRef;
  open: boolean;
  hasPendingPermission: boolean;
  ctx: Ctx;
}) {
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const { t: tc } = useTranslation(chatText);
  const project = useProject(reference, (pr) => ({ displayName: pr.displayName, rootPath: pr.rootPath }));
  const chat = ctx.isChatProject(reference.key);
  const displayName = chat ? tc("title") : project?.displayName;
  const host = ctx.hostLabel(reference.hostId);
  // Menus and the hide dialog name the host too, so the right one of two same-named projects is meant.
  const name = displayName && host ? `${displayName} · ${host}` : displayName;
  const [hovered, setHovered] = useState(false);
  const hide = useHideProject(reference);
  const removal = useDeleteProject(reference);
  const { index, last } = ctx.projectIndex.get(reference.key) ?? { index: 0, last: 0 };
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  // Folded, the header stands in for its rows: it shows the most urgent state among them.
  const projectUrgency = useKeyed(ctx.projectUrgent, reference.key);
  const workspaceUrgency: Bucket = !open ? (projectUrgency ?? "done") : "done";
  const urgent = hasPendingPermission ? "needs_input" : workspaceUrgency;
  // Folded over the workspace that is open right now: the header is the only place left to show it.
  const activeKey = ctx.view.active.workspace?.key ?? null;
  const holdsActive = !open && activeKey !== null && ctx.workspaceProject.get(activeKey) === reference.key;
  const { p, g } = ctx;
  if (!name || !project) return null;

  const buildMenuItems = (): ContextMenuItem[] => [
    {
      id: "new-session",
      label: chat ? tc("newChat") : te("newSession"),
      icon: "SquarePen",
      onPress: () => ctx.view.navigation.openProject(reference),
    },
    {
      id: "toggle-project",
      label: open ? te("collapse") : te("expand"),
      icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => ctx.toggleProject(reference.key),
    },
    {
      id: "group-by-workspace",
      label: te("groupByWorkspace"),
      checked: ctx.settings.groupByWorkspace,
      disabled: ctx.toggleWorkspaceGrouping === null,
      onPress: () => ctx.toggleWorkspaceGrouping?.(),
    },
    ...markReadItem(ctx.unreadInProject(reference.key), ctx, t),
    {
      id: "copy-path",
      label: te("copyPath"),
      icon: "Folder",
      separatorBefore: true,
      onPress: () => {
        copyText(project.rootPath).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
      },
    },
    {
      id: "move-up",
      label: t("moveUp"),
      icon: "ArrowUp",
      separatorBefore: true,
      disabled: index === 0,
      onPress: () => ctx.moveProject(reference.key, -1),
    },
    {
      id: "move-down",
      label: t("moveDown"),
      icon: "ArrowDown",
      disabled: index >= last,
      onPress: () => ctx.moveProject(reference.key, 1),
    },
    {
      id: "reorder",
      label: t("reorder"),
      icon: "ArrowUpDown",
      onPress: ctx.startReorder,
    },
    {
      id: "hide",
      label: t("hide"),
      icon: "EyeOff",
      separatorBefore: true,
      onPress: hide.begin,
    },
    // General's folder holds every free chat; removing it from Paseo would archive them all.
    ...(chat
      ? []
      : [
          {
            id: "remove-project",
            label: t("removeFromPaseo"),
            icon: "Trash2",
            danger: true,
            disabled: !removal.available,
            disabledReason: removal.available ? undefined : t("removeProjectOtherHost"),
            onPress: removal.begin,
          },
        ]),
  ];

  const actionTop = Math.max(2, Math.round((g.rowMinHeight - 24) / 2));

  return (
    <>
    <HideProjectModal name={name} state={hide} p={p} />
    <DeleteProjectModal
      name={name}
      state={removal}
      inProject={(workspaceKey) => ctx.workspaceProject.get(workspaceKey) === reference.key}
      p={p}
    />
    <ContextMenuArea
      onContextMenu={!ctx.reordering ? (x, y) => ctx.openContextMenu(name, x, y, buildMenuItems()) : undefined}
    >
    {/* Hover is tracked on the whole header so moving onto its buttons keeps them shown. */}
    <View
      {...dragSource}
      style={{ marginBottom: g.projectGapBelow }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, selected: holdsActive }}
        accessibilityLabel={name}
        onPress={ctx.guard(() => (ctx.reordering ? undefined : ctx.toggleProject(reference.key)))}
        onLongPress={ctx.compact && !ctx.reordering ? () => ctx.openContextMenu(name, 16, 16, buildMenuItems()) : undefined}
        style={({ pressed }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: 8,
          paddingRight: 64,
          borderRadius: 7,
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
        })}
      >
        <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
          <Icon
            name={ctx.reordering ? "GripVertical" : open ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={hovered ? p.foreground : p.muted}
          />
        </View>
        {/* Not selectable, so dragging the header never selects its name. */}
        <Text
          numberOfLines={1}
          selectable={false}
          style={{
            flex: 1,
            color: holdsActive ? p.foreground : p.muted,
            fontSize: g.titleFontSize,
            fontWeight: "600",
            textAlign: "left",
          }}
        >
          {displayName}
        </Text>
      </Pressable>
      {ctx.reordering ? (
        <View style={{ position: "absolute", right: 6, top: actionTop, flexDirection: "row", gap: 2 }}>
          <MoveButton up disabled={index === 0} onPress={() => ctx.moveProject(reference.key, -1)} p={p} />
          <MoveButton up={false} disabled={index >= last} onPress={() => ctx.moveProject(reference.key, 1)} p={p} />
        </View>
      ) : (
      <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={chat ? tc("newChat") : t("newWorkspaceIn", { name })}
        hitSlop={6}
        onPress={ctx.guard(() => ctx.view.navigation.openProject(reference))}
        style={({ pressed }) => ({
          position: "absolute",
          right: 6,
          top: actionTop,
          width: 24,
          height: 24,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? p.pressed : "transparent",
        })}
      >
        <Icon name="Plus" size={14} color={p.muted} />
      </Pressable>
      {!open && !ctx.reordering && urgent !== "done" && !(hovered && !hide.confirming) ? (
        // Same slot as the hide button, which takes it over on hover, as rows do with archive.
        <View pointerEvents="none" style={{ position: "absolute", right: 38, top: g.rowPaddingY }}>
          <StatusMark bucket={urgent} p={p} />
        </View>
      ) : null}
      {hovered && !hide.confirming ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("hide")}
          hitSlop={6}
          onPress={ctx.guard(hide.begin)}
          style={({ pressed }) => ({
            position: "absolute",
            right: 34,
            top: actionTop,
            width: 24,
            height: 24,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? p.pressed : "transparent",
          })}
        >
          <Icon name="EyeOff" size={14} color={p.muted} />
        </Pressable>
      ) : null}
      </>
      )}
    </View>
    </ContextMenuArea>
    </>
  );
});
