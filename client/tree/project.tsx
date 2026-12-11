// A project block: its header and menu, its rows, pointer rows and the folded groups at its end.
import { memo, useContext, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, useHosts, useProject, useTranslation, useWorkspace, type AgentRef, type ProjectRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import * as PaseoUi from "@getpaseo/plugin/client/ui";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { type ProjectTree, type TreePointer } from "../../shared/tree";
import { worktreeKey } from "../../shared/project-rpc";
import { worktreeBadge, type Bucket } from "../look";
import { ProviderMark, StatusMark, agentBucket } from "../marks";
import { CardDiff, CardLine, CardTitle } from "./hover-card";
import { CardBranch, CardProject, CardTerminals } from "./session-rows";
import { chatText } from "../chat-strings";
import { DeleteProjectModal, HideProjectModal, useDeleteProject, useHideProject } from "../hide-project";
import { MoveButton } from "../project-order";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle } from "../workspace-naming";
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
import { ProjectName, DragItem, Row, titleStyle, Glyph, useDragSource } from "./row";
import { ArchiveButton } from "../archive";
import { SessionBatchRow } from "./batch-row";
import { Node } from "./node";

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
      <Text numberOfLines={1} selectable={false} style={{ flex: 1, color: p.muted, fontSize: g.subFontSize ?? 11, fontWeight: "600", letterSpacing: 0.4 }}>
        {label}
      </Text>
    </View>
  );
});

const HostProjectIcon = (PaseoUi as { ProjectIcon?: typeof PaseoUi.ProjectIcon }).ProjectIcon;

const DEFAULT_PROJECT_INDEX = { index: 0, last: 0 } as const;

/** A project: its header, then its rows on the indented rail; an empty project offers a new chat. */
export const ProjectBlock = memo(function ProjectBlock({ project, ctx }: { project: ProjectTree & { readonly movedOut?: number }; ctx: Ctx }) {
  const ref = ctx.projectRefs.get(project.projectKey);
  // While reordering only the headers show, so the whole list fits and moves read clearly.
  const projectOpen = useKeyed(ctx.projectOpen, ctx.reordering ? "" : project.projectKey) ?? true;
  const open = !ctx.reordering && projectOpen;
  const { p, g } = ctx;
  const { t } = useTranslation(sidebarText);
  const pointers = !ctx.reordering && open ? (project.pointers ?? NO_POINTERS) : NO_POINTERS;
  const chat = ctx.isChatProject(project.projectKey);
  // Rows moved to the pinned section still belong here: the project is not empty for them.
  const empty = project.roots.length === 0 && (project.pointers?.length ?? 0) === 0 && !project.movedOut;
  const activeRootKey = useKeyed(ctx.activeProjectRoot, project.projectKey) ?? null;
  const partition = useKeyed(ctx.projectPartitions, open ? project.projectKey : "") ?? null;
  const shownRoots = ctx.reordering
    ? NO_NODES
    : open
      ? project.roots
      : ctx.settings.keepActiveVisibleWhenCollapsed && activeRootKey !== null
        ? project.roots.filter((root) => root.key === activeRootKey)
        : NO_NODES;
  const activeRoots = open ? (partition?.activeRoots ?? shownRoots) : shownRoots;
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
  const hasVisibleBody = visibleRoots.length > 0 || showBatchRow || pointers.length > 0 || inactive.length > 0 || (open && empty);
  const projectsGroup = ctx.projectsGroup(project.projectKey);
  const target = useMemo(() => ({ group: projectsGroup, key: project.projectKey }), [projectsGroup, project.projectKey]);
  const group = ctx.rootGroup(project.projectKey);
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
      {visibleRoots.map((node, i) => (
        <Node
          key={node.key}
          node={node}
          group={group}
          depth={0}
          place={null}
          trailContinues={EMPTY_LAST_TRAIL.continues}
          trailLast={i === visibleRoots.length - 1 && !showBatchRow && pointers.length === 0 && inactive.length === 0}
          ctx={ctx}
        />
      ))}
      {showBatchRow && capped ? (
        <TrailContext.Provider value={pointers.length === 0 && inactive.length === 0 ? EMPTY_LAST_TRAIL : EMPTY_MID_TRAIL}>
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
      {pointers.map((pointer, i) => (
        <TrailContext.Provider key={pointer.key} value={i === pointers.length - 1 && inactive.length === 0 ? EMPTY_LAST_TRAIL : EMPTY_MID_TRAIL}>
          <PointerRow pointer={pointer} projectKey={project.projectKey} ctx={ctx} />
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
              place={null}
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

/**
 * Stands in a project for its sessions that sit under another project's row (they follow the
 * session that started them). Pressing it jumps to that row; its chevron lists the sessions here.
 */
export function PointerRow({ pointer, projectKey, ctx }: { pointer: TreePointer; projectKey: string; ctx: Ctx }) {
  const rootWorkspace = ctx.workspaceRefs.get(pointer.rootKey);
  const rootAgentRef: AgentRef | string | null = pointer.rootAgent
    ? (ctx.agentRefs.get(pointer.rootAgent) ?? pointer.rootAgent)
    : null;
  if (rootWorkspace) {
    return (
      <PointerRowWithWorkspace
        pointer={pointer}
        projectKey={projectKey}
        ctx={ctx}
        rootWorkspace={rootWorkspace}
        rootAgentRef={rootAgentRef}
      />
    );
  }
  if (rootAgentRef) {
    return (
      <PointerRowWithAgent
        pointer={pointer}
        projectKey={projectKey}
        ctx={ctx}
        rootAgentRef={rootAgentRef}
      />
    );
  }
  return <PointerRowBody pointer={pointer} projectKey={projectKey} ctx={ctx} rootLabel="" />;
}

function PointerRowWithWorkspace({
  pointer,
  projectKey,
  ctx,
  rootWorkspace,
  rootAgentRef,
}: {
  pointer: TreePointer;
  projectKey: string;
  ctx: Ctx;
  rootWorkspace: WorkspaceRef;
  rootAgentRef: AgentRef | string | null;
}) {
  // Named as its row shows it: a workspace row reads its workspace title first.
  const workspaceTitle = useWorkspace(rootWorkspace, (w) => workspaceCustomTitle(w)) ?? null;
  if (workspaceTitle || !rootAgentRef) {
    return <PointerRowBody pointer={pointer} projectKey={projectKey} ctx={ctx} rootLabel={workspaceTitle ?? ""} />;
  }
  return (
    <PointerRowWithAgent
      pointer={pointer}
      projectKey={projectKey}
      ctx={ctx}
      rootAgentRef={rootAgentRef}
    />
  );
}

function PointerRowWithAgent({
  pointer,
  projectKey,
  ctx,
  rootAgentRef,
}: {
  pointer: TreePointer;
  projectKey: string;
  ctx: Ctx;
  rootAgentRef: AgentRef | string;
}) {
  const agentLabel = useAgent(rootAgentRef, (a) => a.title ?? a.provider) ?? "";
  return <PointerRowBody pointer={pointer} projectKey={projectKey} ctx={ctx} rootLabel={agentLabel} />;
}

function PointerRowBody({
  pointer,
  projectKey,
  ctx,
  rootLabel,
}: {
  pointer: TreePointer;
  projectKey: string;
  ctx: Ctx;
  rootLabel: string;
}) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const projectRef = ctx.projectRefs.get(pointer.rootProject);
  const label = t("pointerRow", { n: pointer.agents.length, root: rootLabel });
  const listKey = `${pointer.key}\u0000${projectKey}`;
  const open = useKeyed(ctx.groupOpen, listKey) === true;
  const trail = useContext(TrailContext);
  return (
    <>
      <Row depth={0} active={false} label={label} onPress={() => ctx.reveal(pointer.rootProject, pointer.rootKey)} ctx={ctx}>
        {(hovered) => (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={t(open ? "pointerHide" : "pointerShow")}
              hitSlop={6}
              onPress={(e) => {
                e.stopPropagation();
                ctx.guard(() => ctx.toggleGroup(listKey))();
              }}
            >
              <Glyph name={open ? "ChevronDown" : "CornerUpRight"} ctx={ctx} />
            </Pressable>
            <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
              {t("pointerCount", { n: pointer.agents.length })}
              {projectRef ? <ProjectName reference={projectRef} /> : null}
              {rootLabel ? ` · ${rootLabel}` : ""}
            </Text>
          </>
        )}
      </Row>
      {open
        ? pointer.agents.map((agentKey, i) => (
            <TrailContext.Provider
              key={agentKey}
              value={{ continues: [...trail.continues, !trail.last], last: i === pointer.agents.length - 1 }}
            >
              <PointedAgentRow
                agentKey={agentKey}
                rootProject={pointer.rootProject}
                rootKey={pointer.rootKey}
                ctx={ctx}
              />
            </TrailContext.Provider>
          ))
        : null}
    </>
  );
}

interface PointedAgentRowProps {
  agentKey: string;
  rootProject: string;
  rootKey: string;
  ctx: Ctx;
}

interface PointedWorkspaceSnapshot {
  readonly branch: string | null;
  readonly additions: number | null;
  readonly deletions: number | null;
}

/** One session a pointer row lists: opens it, which also shows it under its root. */
export function PointedAgentRow(props: PointedAgentRowProps) {
  const wsKey = props.ctx.agentWorkspace.get(props.agentKey) ?? null;
  const wsRef = wsKey ? (props.ctx.workspaceRefs.get(wsKey) ?? null) : null;
  if (wsKey && wsRef) {
    return <PointedAgentRowWithWorkspace {...props} wsKey={wsKey} wsRef={wsRef} />;
  }
  return <PointedAgentRowBody {...props} wsKey={wsKey} ws={null} />;
}

function PointedAgentRowWithWorkspace(props: PointedAgentRowProps & { wsKey: string; wsRef: WorkspaceRef }) {
  const ws = useWorkspace(props.wsRef, (w) => ({
    branch: w.branch,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  return <PointedAgentRowBody {...props} ws={ws} />;
}

function PointedAgentRowBody({
  agentKey,
  rootProject,
  rootKey,
  ctx,
  wsKey,
  ws,
}: PointedAgentRowProps & { wsKey: string | null; ws: PointedWorkspaceSnapshot | null }) {
  const { p } = ctx;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const reference = ctx.agentRefs.get(agentKey);
  const agent = useAgent(reference ?? agentKey, (a) => ({
    title: a.title,
    provider: a.provider,
    status: a.status,
    backgroundWork: a.backgroundWork,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    parentAgent: a.parentAgent?.key ?? null,
    cwd: a.cwd,
  }));
  const worktree = useKeyed(ctx.worktrees, reference && agent ? worktreeKey(reference.hostId, agent.cwd) : "") ?? null;
  const badge = worktreeBadge(worktree);
  const title = agent?.title || agent?.provider || agentKey;
  const active = useKeyed(ctx.activeRow, agentKey) === true;
  const pendingPerm = useKeyed(ctx.pendingPermissions, reference?.key ?? "") === true;
  const diff = wsKey && ws && ws.additions !== null && ws.deletions !== null ? { additions: ws.additions, deletions: ws.deletions } : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "jump-parent",
        label: t("pointerJumpToParent"),
        icon: "CornerUpRight",
        onPress: () => ctx.reveal(rootProject, rootKey),
      },
    ];
    const unread = ctx.unreadUnder(agentKey);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    }
    if (agent) {
      items.push({
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(agent.cwd).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      });
    }
    if (reference) {
      items.push({
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        separatorBefore: !agent,
        onPress: () => {
          copyText(`${title} (${reference.id})`).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      });
    }
    return items;
  };

  const detailLines = agent ? (
    <>
      <CardProject projectKey={rootProject} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={wsKey ? ws?.branch : null} p={p} />
      <CardLine icon="Folder" p={p}>{agent.cwd}</CardLine>
      {diff ? <CardDiff additions={diff.additions} deletions={diff.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={wsKey} ctx={ctx} />
    </>
  ) : undefined;

  return (
    <Row
      depth={1}
      active={active}
      label={title}
      onPress={() =>
        reference
          ? ctx.openAgentRow
            ? ctx.openAgentRow(reference)
            : ctx.getView().navigation.openAgent(reference)
          : undefined
      }
      onLongPress={() => ctx.openContextMenu(title, 16, 16, buildMenuItems(), detailLines)}
      onContextMenu={(x, y) => ctx.openContextMenu(title, x, y, buildMenuItems(), detailLines)}
      card={
        agent
          ? () => (
              <>
                <CardTitle mark={<ProviderMark provider={agent.provider} hostId={reference?.hostId} p={p} />} title={title} p={p} />
                {detailLines}
              </>
            )
          : undefined
      }
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {agent ? <ProviderMark provider={agent.provider} hostId={reference?.hostId} p={p} /> : null}
          <Text numberOfLines={1} style={titleStyle(ctx, hovered, active)}>
            {title}
          </Text>
          {agent && reference ? <StatusMark bucket={agentBucket(agent, pendingPerm)} p={p} /> : null}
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
    <Row depth={0} active={false} label={t("startChat")} onPress={() => ctx.getView().navigation.openProject(reference)} ctx={ctx}>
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
  const removal = useDeleteProject(reference, ctx.ownHost);
  const { index, last } = useKeyed(ctx.projectIndex, reference.key) ?? DEFAULT_PROJECT_INDEX;
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  // Folded, the header stands in for its rows: it shows the most urgent state among them.
  const projectUrgency = useKeyed(ctx.projectUrgent, reference.key);
  const workspaceUrgency: Bucket = !open ? (projectUrgency ?? "done") : "done";
  const urgent = hasPendingPermission ? "needs_input" : workspaceUrgency;
  // Folded over the workspace that is open right now: the header is the only place left to show it.
  const activeInProject = useKeyed(ctx.activeWorkspaceProject, reference.key) === true;
  const holdsActive = !open && activeInProject;
  const { p, g } = ctx;
  if (!name || !project) return null;

  const buildMenuItems = (): ContextMenuItem[] => [
    {
      id: "new-session",
      label: chat ? tc("newChat") : te("newSession"),
      icon: "SquarePen",
      onPress: () => ctx.getView().navigation.openProject(reference),
    },
    {
      id: "toggle-project",
      label: open ? te("collapse") : te("expand"),
      icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => ctx.toggleProject(reference.key),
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
    ...(ctx.canDragProjects !== false
      ? [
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
      onContextMenu={!ctx.reordering ? (x, y) => ctx.openContextMenu(name, x, y, buildMenuItems()) : undefined}
    >
    {/* Hover is tracked on the whole header so moving onto its buttons keeps them shown. */}
    <View
      {...dragSource}
      style={{ marginBottom: g.projectGapBelow }}
      onPointerEnter={ctx.compact ? undefined : () => setHovered(true)}
      onPointerLeave={ctx.compact ? undefined : () => setHovered(false)}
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
        {HostProjectIcon && ctx.settings.showProjectIcons && !chat ? (
          <View style={{ flexShrink: 0 }}>
            <HostProjectIcon
              project={reference}
              size={Math.max(14, Math.min(20, g.titleFontSize + 2))}
              displayName={displayName}
            />
          </View>
        ) : null}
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
        onPress={ctx.guard(() => ctx.getView().navigation.openProject(reference))}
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
