// A project block: its header and menu, its rows and the folded groups at its end.
import { memo, useContext, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { useProject, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon, ProjectIcon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { noProjectHostId, type ProjectTree } from "../../shared/tree";
import { WorkspaceActivityMark } from "../marks";
import { chatText } from "../chat-strings";
import { DeleteProjectModal, HideProjectModal, useDeleteProject, useHideProject } from "../hide-project";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import {
  EMPTY_LAST_TRAIL,
  TrailContext,
  DragTargetContext,
  type Ctx,
  NO_NODES,
  IDLE_CONTINUES,
  EMPTY_MID_TRAIL,
} from "./context";
import { DragItem, Row, titleStyle, FoldGlyph, Glyph, HoverButton, useDragSource, useRowHover } from "./row";
import { SessionBatchRow } from "./batch-row";
import { Node } from "./node";
import { HeadingPin, headingIconSize, SectionHeading } from "./section-heading";

const DEFAULT_PROJECT_INDEX = { index: 0, last: 0 } as const;

/** A project: its header, then its rows on the indented rail; an empty project offers a new chat. */
export const ProjectBlock = memo(function ProjectBlock({ project, ctx }: { project: ProjectTree & { readonly movedOut?: number }; ctx: Ctx }) {
  const ref = ctx.projectRefs.get(project.projectKey);
  const noProjectHost = noProjectHostId(project.projectKey);
  const synthetic = noProjectHost !== null;
  const open = useKeyed(ctx.projectOpen, project.projectKey) ?? true;
  const { p, g } = ctx;
  const { t } = useTranslation(sidebarText);
  const chat = useKeyed(ctx.chatProjects, project.projectKey);
  const activeRootKey = useKeyed(ctx.activeProjectRoot, project.projectKey) ?? null;
  const runningRootKeys = useKeyed(
    ctx.runningProjectRoots,
    !open && ctx.settings.keepRunningVisibleWhenCollapsed ? project.projectKey : "",
  ) ?? null;
  const partition = useKeyed(ctx.projectPartitions, open ? project.projectKey : "") ?? null;
  const shownRoots = useMemo(() => {
    if (open) return project.roots;
    const keepActive = ctx.settings.keepActiveVisibleWhenCollapsed && activeRootKey !== null;
    const keepRunning = ctx.settings.keepRunningVisibleWhenCollapsed && Boolean(runningRootKeys?.size);
    if (!keepActive && !keepRunning) return NO_NODES;
    return project.roots.filter(
      (root) => (keepActive && root.key === activeRootKey) || Boolean(runningRootKeys?.has(root.key)),
    );
  }, [
    open,
    project.roots,
    ctx.settings.keepActiveVisibleWhenCollapsed,
    ctx.settings.keepRunningVisibleWhenCollapsed,
    activeRootKey,
    runningRootKeys,
  ]);
  const activeRoots = open ? (partition?.activeRoots ?? shownRoots) : shownRoots;
  const empty = !activeRoots.length && !project.roots.length && !project.movedOut;
  // General's empty workspaces are chats never started (each new chat opens one): not worth a row.
  const inactive = open ? (partition?.inactive ?? (!chat ? (project.idle ?? NO_NODES) : NO_NODES)) : NO_NODES;
  const batchGroupKey = `proj:${project.projectKey}`;
  const capped = useKeyed(ctx.groupCaps, open ? batchGroupKey : "") ?? null;
  const visibleRoots = open && capped ? capped.visible : activeRoots;
  const showBatchRow = open && capped !== null && (capped.hiddenCount > 0 || capped.canCollapse);
  // The key the idle-workspaces group used, so a group someone opened stays open.
  const inactiveKey = `idle:${project.projectKey}`;
  const inactiveOpen = useKeyed(ctx.groupOpen, open && inactive.length > 0 ? inactiveKey : "") === true;
  const inactiveBatchKey = `inactive:${project.projectKey}`;
  const cappedInactive = useKeyed(ctx.groupCaps, open && inactiveOpen && inactive.length > 0 ? inactiveBatchKey : "") ?? null;
  const visibleInactive = open && inactiveOpen && cappedInactive ? cappedInactive.visible : inactive;
  const showInactiveBatchRow =
    open && inactiveOpen && cappedInactive !== null && (cappedInactive.hiddenCount > 0 || cappedInactive.canCollapse);
  const hasVisibleBody = visibleRoots.length > 0 || showBatchRow || inactive.length > 0 || (open && empty);
  // Pinned and unpinned projects are separate drag bands.
  const pinned = useKeyed(ctx.projectPinned, ctx.compact ? "" : project.projectKey) === true;
  const projectsGroup = ctx.projectsGroup(project.projectKey, pinned);
  const target = useMemo(() => ({ group: projectsGroup, key: project.projectKey }), [projectsGroup, project.projectKey]);
  const group = ctx.rootGroup(project.projectKey);
  const railStart = g.rowMinHeight / 2 + (ctx.settings.showProjectIcons && !chat && !synthetic ? headingIconSize(g) / 2 + 2 : 8);
  if (!ref && !synthetic) return null;
  return (
    <DragItem target={target} inset={0} paddingBottom={hasVisibleBody ? g.projectBlockGap : 2} ctx={ctx}>
      <DragTargetContext.Provider value={target}>
        {ref ? <ProjectRow reference={ref} open={open} ctx={ctx} />
          : <NoProjectRow projectKey={project.projectKey} hostId={noProjectHost!} open={open} ctx={ctx} />}
      </DragTargetContext.Provider>
      {hasVisibleBody ? (
        // The project's line leaves its leading icon and runs down to the first row.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: g.x0 - 0.5,
            // From just under the icon (centred in the header) to the first row's top.
            top: railStart,
            height: Math.max(0, g.rowMinHeight + g.projectGapBelow + 2 - railStart),
            width: 1,
            backgroundColor: p.guide,
          }}
        />
      ) : null}
      {open && empty && ref ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <StartChatRow reference={ref} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {visibleRoots.map((node, i) => (
        <Node
          key={node.key}
          node={node}
          group={group}
          depth={0}
          trailContinues={EMPTY_LAST_TRAIL.continues}
          trailLast={i === visibleRoots.length - 1 && !showBatchRow && inactive.length === 0}
          ctx={ctx}
        />
      ))}
      {showBatchRow && capped ? (
        <TrailContext.Provider value={inactive.length === 0 ? EMPTY_LAST_TRAIL : EMPTY_MID_TRAIL}>
          <SessionBatchRow
            hiddenCount={capped.hiddenCount}
            canCollapse={capped.canCollapse}
            hiddenStatus={capped.hiddenStatus}
            depth={0}
            onExpand={() => ctx.expandGroupBatch(batchGroupKey, activeRoots, new Set(capped.visible.map((n) => n.key)))}
            onCollapse={() => ctx.collapseGroupBatch(batchGroupKey)}
            ctx={ctx}
          />
        </TrailContext.Provider>
      ) : null}
      {inactive.length > 0 ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <FoldGroupRow
            label={t("inactiveGroup", { n: inactive.length })}
            open={inactiveOpen}
            onPress={() => ctx.toggleGroup(inactiveKey)}
            onArchiveAll={() => {
              // The rows register what archiving them takes only once drawn.
              if (!inactiveOpen) ctx.toggleGroup(inactiveKey);
              ctx.expandGroupAll(inactiveBatchKey, inactive.length);
              ctx.archiveRows(inactive.map((node) => node.key));
            }}
            ctx={ctx}
          />
        </TrailContext.Provider>
      ) : null}
      {inactive.length > 0 && inactiveOpen
        ? visibleInactive.map((node, i) => (
            <Node
              key={node.key}
              node={node}
              group={inactiveKey}
              depth={1}
              trailContinues={IDLE_CONTINUES}
              trailLast={i === visibleInactive.length - 1 && !showInactiveBatchRow}
              ctx={ctx}
            />
          ))
        : null}
      {showInactiveBatchRow && cappedInactive ? (
        <TrailContext.Provider value={{ continues: IDLE_CONTINUES, last: true }}>
          <SessionBatchRow
            hiddenCount={cappedInactive.hiddenCount}
            canCollapse={cappedInactive.canCollapse}
            hiddenStatus={cappedInactive.hiddenStatus}
            depth={1}
            onExpand={() =>
              ctx.expandGroupBatch(inactiveBatchKey, inactive, new Set(cappedInactive.visible.map((n) => n.key)))
            }
            onCollapse={() => ctx.collapseGroupBatch(inactiveBatchKey)}
            ctx={ctx}
          />
        </TrailContext.Provider>
      ) : null}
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
  const usable = onArchiveAll && !ctx.selectionActive;
  return (
    <Row
      depth={0}
      active={false}
      expanded={open}
      label={label}
      onPress={onPress}
      onLongPress={usable ? () => ctx.openContextMenu(label, 16, 16, menu()) : undefined}
      onContextMenu={usable ? (x, y) => ctx.openContextMenu(label, x, y, menu()) : undefined}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <FoldGlyph open={open} ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {label}
          </Text>
          {usable && hovered ? <HoverButton icon="Archive" onPress={ctx.guard(onArchiveAll)} label={t("inactiveArchiveAll")} ctx={ctx} /> : null}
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
    <Row depth={0} active={false} label={t("startChat")} onPress={() => ctx.beginNavigation().navigation.openProject(reference)} ctx={ctx}>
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

/** The leading slot anchors the tree rail. New workspace and hover actions stay at the right. */
export const ProjectRow = memo(function ProjectRow({
  reference,
  open,
  ctx,
}: {
  reference: ProjectRef;
  open: boolean;
  ctx: Ctx;
}) {
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const { t: tc } = useTranslation(chatText);
  const project = useProject(reference, (pr) => ({ displayName: pr.displayName, rootPath: pr.rootPath }));
  const chat = useKeyed(ctx.chatProjects, reference.key);
  const displayName = chat ? tc("title") : project?.displayName;
  const host = ctx.hostLabel(reference.hostId);
  const { hovered, onPointerEnter, onPointerLeave } = useRowHover(ctx.compact);
  const hide = useHideProject(reference);
  const removal = useDeleteProject(reference, ctx.ownHost);
  const { index, last } = useKeyed(ctx.projectIndex, reference.key) ?? DEFAULT_PROJECT_INDEX;
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  // Folded, the header stands in for its rows: it shows the most urgent state among them.
  const activity = useKeyed(ctx.projectActivity, !open ? reference.key : "");
  // Folded over the workspace that is open right now: the header is the only place left to show it.
  const activeInProject = useKeyed(ctx.activeWorkspaceProject, reference.key) === true;
  const holdsActive = !open && activeInProject;
  const pinned = useKeyed(ctx.projectPinned, reference.key) === true;
  const { p, g } = ctx;
  if (!displayName || !project) return null;
  // Distinguish same-named projects in menus and dialogs.
  const name = host ? `${displayName} · ${host}` : displayName;
  const projectsGroup = ctx.projectsGroup(reference.key, pinned);

  const buildMenuItems = (): ContextMenuItem[] => [
    {
      id: "new-session",
      label: chat ? tc("newChat") : te("newWorkspace"),
      icon: "SquarePen",
      onPress: () => ctx.beginNavigation().navigation.openProject(reference),
    },
    {
      id: "toggle-project",
      label: open ? te("collapse") : te("expand"),
      icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => ctx.toggleProject(reference.key),
    },
    {
      id: "toggle-project-pin",
      label: pinned ? t("unpinProject") : t("pinProject"),
      icon: pinned ? "PinOff" : "Pin",
      onPress: () => ctx.toggleProjectPin(reference.key),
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
    // Pinned projects reorder among themselves in every sort mode.
    ...(ctx.canMoveItem(projectsGroup)
      ? [
          {
            id: "move-up",
            label: t("moveUp"),
            icon: "ArrowUp",
            separatorBefore: true,
            disabled: index === 0,
            onPress: () => ctx.moveItem(projectsGroup, reference.key, -1),
          },
          {
            id: "move-down",
            label: t("moveDown"),
            icon: "ArrowDown",
            disabled: index >= last,
            onPress: () => ctx.moveItem(projectsGroup, reference.key, 1),
          },
        ]
      : []),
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
      onContextMenu={(x, y) => ctx.openContextMenu(name, x, y, buildMenuItems())}
    >
    {/* Hover is tracked on the whole header so moving onto its buttons keeps them shown. */}
    <View
      {...dragSource}
      style={{ marginBottom: g.projectGapBelow }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        accessibilityState={{ selected: holdsActive }}
        accessibilityLabel={name}
        onPress={ctx.guard(() => ctx.toggleProject(reference.key))}
        onLongPress={ctx.compact ? () => ctx.openContextMenu(name, 16, 16, buildMenuItems()) : undefined}
        style={({ pressed }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: g.x0 - 8,
          paddingRight: activity ? 86 + 28 * (activity.length - 1) : 64,
          borderRadius: 7,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
        })}
      >
        <SectionHeading
          label={displayName}
          icon={ctx.settings.showProjectIcons && !chat ? (
            <ProjectIcon project={reference} size={headingIconSize(g)} displayName={displayName} />
          ) : null}
          open={open}
          color={holdsActive || hovered ? p.foreground : p.muted}
          g={g} p={p}
        />
        {/* Follows the title, so the trailing marks and buttons keep their slots. */}
        <HeadingPin pinned={pinned} hovered={hovered && !hide.confirming} label={pinned ? t("unpinProject") : t("pinProject")}
          onPress={ctx.compact || ctx.selectionActive ? undefined : ctx.guard(() => ctx.toggleProjectPin(reference.key))} g={g} p={p} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={chat ? tc("newChat") : t("newWorkspaceIn", { name })}
        hitSlop={6}
        onPress={ctx.guard(() => ctx.beginNavigation().navigation.openProject(reference))}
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
      {activity && !(hovered && !hide.confirming) ? (
        // Same slot as the hide button, which takes it over on hover, as rows do with archive.
        <View pointerEvents="none" style={{ position: "absolute", right: 38, top: 0, bottom: 0, justifyContent: "center" }}>
          <WorkspaceActivityMark activity={activity} p={p} />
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
    </View>
    </ContextMenuArea>
    </>
  );
});

/** The header of a host's workspaces that belong to no project (Paseo 0.22). It folds, pins and
 *  moves like a project; it has no folder to open, copy, hide or remove. */
export const NoProjectRow = memo(function NoProjectRow({
  projectKey,
  hostId,
  open,
  ctx,
}: {
  projectKey: string;
  hostId: string;
  open: boolean;
  ctx: Ctx;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const displayName = t("noProject");
  const host = ctx.hostLabel(hostId);
  const { hovered, onPointerEnter, onPointerLeave } = useRowHover(ctx.compact);
  const { index, last } = useKeyed(ctx.projectIndex, projectKey) ?? DEFAULT_PROJECT_INDEX;
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  const activity = useKeyed(ctx.projectActivity, !open ? projectKey : "");
  const activeInProject = useKeyed(ctx.activeWorkspaceProject, projectKey) === true;
  const holdsActive = !open && activeInProject;
  const pinned = useKeyed(ctx.projectPinned, projectKey) === true;
  const { p, g } = ctx;
  const name = host ? `${displayName} · ${host}` : displayName;
  const projectsGroup = ctx.projectsGroup(projectKey, pinned);

  const buildMenuItems = (): ContextMenuItem[] => [
    {
      id: "toggle-project",
      label: open ? te("collapse") : te("expand"),
      icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => ctx.toggleProject(projectKey),
    },
    {
      id: "toggle-project-pin",
      label: pinned ? t("unpinProject") : t("pinProject"),
      icon: pinned ? "PinOff" : "Pin",
      onPress: () => ctx.toggleProjectPin(projectKey),
    },
    ...markReadItem(ctx.unreadInProject(projectKey), ctx, t),
    ...(ctx.canMoveItem(projectsGroup)
      ? [
          {
            id: "move-up",
            label: t("moveUp"),
            icon: "ArrowUp",
            separatorBefore: true,
            disabled: index === 0,
            onPress: () => ctx.moveItem(projectsGroup, projectKey, -1),
          },
          {
            id: "move-down",
            label: t("moveDown"),
            icon: "ArrowDown",
            disabled: index >= last,
            onPress: () => ctx.moveItem(projectsGroup, projectKey, 1),
          },
        ]
      : []),
  ];

  return (
    <ContextMenuArea
      onContextMenu={(x, y) => ctx.openContextMenu(name, x, y, buildMenuItems())}
    >
      <View
        {...dragSource}
        style={{ marginBottom: g.projectGapBelow }}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <Pressable
          accessibilityRole="button"
          aria-expanded={open}
          accessibilityState={{ selected: holdsActive }}
          accessibilityLabel={name}
          onPress={ctx.guard(() => ctx.toggleProject(projectKey))}
          onLongPress={ctx.compact ? () => ctx.openContextMenu(name, 16, 16, buildMenuItems()) : undefined}
          style={({ pressed }) => ({
            minHeight: g.rowMinHeight,
            paddingVertical: g.rowPaddingY,
            paddingLeft: g.x0 - 8,
            paddingRight: activity ? 52 + 28 * (activity.length - 1) : 12,
            borderRadius: 7,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
          })}
        >
          <SectionHeading
            label={displayName}
            icon={null}
            open={open}
            color={holdsActive || hovered ? p.foreground : p.muted}
            g={g}
            p={p}
          />
          <HeadingPin pinned={pinned} hovered={hovered} label={pinned ? t("unpinProject") : t("pinProject")}
            onPress={ctx.compact || ctx.selectionActive ? undefined : ctx.guard(() => ctx.toggleProjectPin(projectKey))} g={g} p={p} />
        </Pressable>
        {activity ? (
          <View pointerEvents="none" style={{ position: "absolute", right: 10, top: 0, bottom: 0, justifyContent: "center" }}>
            <WorkspaceActivityMark activity={activity} p={p} />
          </View>
        ) : null}
      </View>
    </ContextMenuArea>
  );
});
