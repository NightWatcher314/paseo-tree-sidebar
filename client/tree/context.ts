// Shared pieces of the tree sidebar: the context every row reads (`Ctx`), drag and trail state, constants.
import type { AgentDetails } from "../agent-activity";
import type { RunningEntry } from "../../shared/running-items";
import type { WorkspaceTerminalRowItem } from "./terminal-rows";
import type { ClosedPartition } from "../../shared/closed-sessions";
import { type ReactNode, createContext } from "react";
import { View } from "react-native";
import {
  type AgentRef,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { type WorktreeInfo } from "../../shared/project-rpc";
import { type Lane, type TreeNode } from "../../shared/tree";
import { type SidebarGeometry, type SidebarSettings } from "../../shared/sidebar-settings";
import { type CappedSessionsResult } from "../../shared/sidebar-logic";
import { type DragItemState, type NodeDescendantSummary } from "../../shared/sidebar-perf";
import { type Palette } from "../look";
import type { ScheduledTask } from "../../shared/heartbeat-index";
import type { Activity } from "../../shared/workspace-activity";
import type { LinkedActivity } from "../../shared/session-status";
import type { Bucket } from "../look";
import { type ProviderSubagents } from "../running-items";
import { type KeyedStore } from "../keyed-store";
import type { SessionTime } from "../../shared/session-time";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { type SelectedRowDescriptor } from "../sidebar/batch-actions";
import { type SelectionModifiers } from "../../shared/sidebar-selection";
import { type WorkspaceTerminals } from "../terminal-index";
import type { ArchiveGuard } from "../sidebar/archive-guard";
import type { WorkspaceTabs } from "../sidebar/workspace-tabs";
import { type WorkspaceLayoutGetter } from "../workspace-layout";

export const ROOT = "__root__";

export const NEVER = () => false;

export const DAY_MS = 86_400_000;


export const EMPTY_KEYS: ReadonlySet<string> = new Set();

/** Where a row sits in the tree: per ancestor column, whether its line continues; and whether
 *  the row is its parent's last child (its elbow ends the line). */
export interface Trail {
  readonly continues: readonly boolean[];
  readonly last: boolean;
}

export const EMPTY_LAST_TRAIL: Trail = { continues: [], last: true };

export const TrailContext = createContext<Trail>(EMPTY_LAST_TRAIL);

/** The group projects are dragged in; sessions are dragged among their parent's children. */
export const PROJECTS = "__projects__";

/** The drag group of the projects in one host's section; all projects share one with a single host. */
export const projectsGroup = (hostId: string | null) => (hostId === null ? PROJECTS : `${PROJECTS}\u0000${hostId}`);

export const isProjectsGroup = (group: string) => group === PROJECTS || group.startsWith(`${PROJECTS}\u0000`);

export interface DragTarget {
  readonly group: string;
  readonly key: string;
}

/** The draggable item a row stands for; null for rows that do not move (a new chat row). */
export const DragTargetContext = createContext<DragTarget | null>(null);

export interface Drag extends DragTarget {
  readonly dy: number;
}

/** Where the dragged item would land: on this item's top or bottom edge. */
export interface DropMark extends DragTarget {
  readonly edge: "top" | "bottom";
}

/** Stable lookup key for `dragItems` KeyedStore, so 60fps drag frames only re-render affected items. */
export const dragItemKey = (target: DragTarget) => `${target.group}\u0000${target.key}`;

/** A branch among a row's nested sessions, ready to draw. */
export interface BranchBelow {
  readonly label: string;
  /** The worktree's folder for a linked worktree (its color); null for the main checkout. */
  readonly worktreePath: string | null;
  readonly count: number;
}

/** Pre-partitioned roots for an open project: active roots vs quiet/empty inactive rows. */
export interface ProjectPartition {
  readonly activeRoots: readonly TreeNode[];
  readonly inactive: readonly TreeNode[];
}

export interface ProjectIndexEntry {
  readonly index: number;
  readonly last: number;
}

export interface Ctx {
  readonly focusedKey?: string;
  fullNodes: KeyedStore<TreeNode>;
  agentClosed: KeyedStore<boolean>;
  /** Archive follows real agent ancestry even if a child is pinned elsewhere. */
  archiveStore: KeyedStore<Pick<NodeDescendantSummary, "totalCount" | "hasActiveDescendants">>;
  agentDetails: KeyedStore<AgentDetails>;
  times: KeyedStore<SessionTime>;
  schedules: KeyedStore<readonly ScheduledTask[]>;
  choosePinGroup(key: string, label: string): void;
  focusSession(key: string, label: string): void;
  closedPartitions: KeyedStore<ClosedPartition>;
  archiveClosedRows(keys: readonly string[], parentKey: string, beforeMs?: number): void;
  /** Cancel any queued row tap before a direct navigation, such as opening a terminal or sub-agent. */
  beginNavigation(): PluginSidebarViewProps;
  /** Opens a workspace row with immediate optimistic active highlight, prompt mobile dismiss, and lightweight cross-workspace navigation. */
  openWorkspaceRow(workspace: WorkspaceRef, main?: AgentRef): void;
  resumeWorkspace(workspace: WorkspaceRef): void;
  openWorkspaceTab(workspace: WorkspaceRef, tabId: string): void;
  closeWorkspaceTab(workspace: WorkspaceRef, tabId: string): void;
  workspaceTabs: KeyedStore<WorkspaceTabs>;
  focusedTerminal: KeyedStore<string>;
  archiveGuard: ArchiveGuard;
  /** Opens an agent row with immediate optimistic active highlight and prompt mobile dismiss. */
  openAgentRow(agent: AgentRef): void;
  /** True when the host navigation object exposes `openProviderSubagent`. */
  hasOpenProviderSubagent: boolean;
  /** The host id of the daemon serving this plugin, once known; null before or when unavailable. */
  ownHost: string | null;
  /** Workspace layout handle source, used to open and track `paseo/subagent` and `tree-sidebar/background-work` tabs on `ownHost`. */
  workspaceLayout?: WorkspaceLayoutGetter;
  /** True for the currently active row key (workspace, agent, or pointed agent). */
  activeRow: KeyedStore<boolean>;
  /** True for the project holding the currently active workspace (for collapsed project headers). */
  activeWorkspaceProject: KeyedStore<boolean>;
  /** Project key → root node key on the active path (for collapsed projects and older-root exemption). */
  activeProjectRoot: KeyedStore<string>;
  /** Project key → root node keys holding running or needs-input work. */
  runningProjectRoots: KeyedStore<ReadonlySet<string>>;
  /** Parent node key → direct child node key on the active path (for collapsed branches). */
  activeNodeChild: KeyedStore<string>;
  /** True for the currently focused running-item tab key (`subagentTabKey` or `backgroundWorkTabKey`), so only that row re-renders. */
  activeSubagent: KeyedStore<boolean>;
  /** Parent `AgentRef.key` → focused running-entry key (`sub:<id>` or `bg:<id>`), kept visible past `maxRunningRows`. */
  focusedSubagentEntry: KeyedStore<string>;
  /** Drag offset and drop-mark edge per `dragItemKey(target)`; at most 2 entries active during 60fps drag. */
  dragItems: KeyedStore<DragItemState>;
  /** The host's name, when more than one host is configured (the sidebar is then split by host); else null. */
  hostLabel(hostId: string): string | null;
  /**
   * How a row's checkout (worktree folder and branch) meets the rows drawn right above and below it.
   * Consecutive rows in one checkout form a run: the badge shows on its first row, the color bar runs
   * unbroken to its last. Keyed by `nodeKey` so branch changes re-render only affected rows.
   */
  lanes: KeyedStore<Lane>;
  /**
   * The branches a row's nested sessions work on, most used first, when any differs from the row's
   * own; absent otherwise. Keyed by `nodeKey`.
   */
  branchesBelow: KeyedStore<readonly BranchBelow[]>;
  /** The drag group a project header moves in: its host's section, or all projects with one host. */
  projectsGroup(projectKey: string): string;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  compact: boolean;
  workspaceRefs: ReadonlyMap<string, WorkspaceRef>;
  projectRefs: ReadonlyMap<string, ProjectRef>;
  agentRefs: ReadonlyMap<string, AgentRef>;
  agentProviders: ReadonlyMap<string, string>;
  /** Each agent’s own status, independent of folding and workspace activity. */
  agentBuckets: KeyedStore<Bucket | undefined>;
  /** Provider sub-agents (Claude Agent/Task/Workflow, Codex sub-threads) per host. */
  subagents: ProviderSubagents;
  agentWorkspace: ReadonlyMap<string, string>;
  workspaceProject: ReadonlyMap<string, string>;
  /** Open terminals and scripts per workspace key; rows subscribe to their own workspace key. */
  workspaceTerminals: KeyedStore<WorkspaceTerminals>;
  /** Aggregated descendant running/active/urgency summaries computed once at top level; rows read
   *  their own key (`useKeyed`) so a status change re-renders only the rows it touches. */
  descendantSummary: KeyedStore<NodeDescendantSummary>;
  /** Running, needs-input and failed sessions in the workspaces a root dispatched into. */
  linkedActivity: KeyedStore<LinkedActivity>;
  /** Only matching descendants, for the fold button during search. */
  searchSummary: KeyedStore<NodeDescendantSummary>;
  /** Alert and progress counts in workspaces, by project. */
  projectActivity: KeyedStore<Activity>;
  workspaceActivity: KeyedStore<Activity>;
  /** Agents with background work. The value indicates whether their host is online. */
  backgroundWorkAgents: KeyedStore<boolean>;
  /** The git worktree of each session folder on the plugin's own host, keyed by `worktreeKey(hostId, cwd)`;
   *  folders outside git and other hosts' folders are absent. */
  worktrees: KeyedStore<Extract<WorktreeInfo, { kind: "git" }>>;
  /** Whether AI rename has a title plugin to answer it on a host; ref-backed so 30s polling never invalidates Ctx. */
  retitleAvailable(hostId: string): boolean;
  /** Per-project open state, keyed by `projectKey`. */
  projectOpen: KeyedStore<boolean>;
  /** Per-node open state (for nodes with children), keyed by `node.key`. */
  nodeOpen: KeyedStore<boolean>;
  toggleProject(projectKey: string): void;
  toggleNode(nodeKey: string, hasChildren: boolean): void;
  /** Groups closed by default (a project's inactive group, running work, pinned nodes); keyed by group key. */
  groupOpen: KeyedStore<boolean>;
  toggleGroup(key: string): void;
  /** Pinned within its level: first among its siblings (see `hoistLevelPins`), keyed by `node.key`. */
  levelPinned: KeyedStore<boolean>;
  /** Top-level workspace membership, keyed by the host-scoped workspace ref. */
  topPinned: KeyedStore<boolean>;
  setPins(keys: readonly string[], pinned: boolean): void;
  /** Projects pinned above the others, keyed by `projectKey`. */
  projectPinned: KeyedStore<boolean>;
  toggleProjectPin(projectKey: string): void;
  /** Pinned projects can be reordered among themselves in every project sort mode. */
  canReorderPinnedProjects?: boolean;
  mainChats: KeyedStore<string | null>;
  setMainChat(workspaceKey: string, agentKey: string | null): void;
  legacyPins: KeyedStore<boolean>;
  /** The chat folder's project, drawn as "General". */
  isChatProject(projectKey: string): boolean;
  /** Pre-partitioned `activeRoots` and `inactive` rows per `projectKey`, so `ProjectBlock` never re-filters. */
  projectPartitions: KeyedStore<ProjectPartition>;
  /** Precomputed per-group `maxVisibleSessions` cap results, keyed by `proj:<key>`, `inactive:<key>`, `pins:<group>`, `node:<key>` or `closed:<key>`. */
  groupCaps: KeyedStore<CappedSessionsResult>;
  /** Reveals one more batch of hidden rows in `groupKey` (session-only memory state). */
  expandGroupBatch(groupKey: string, nodes: readonly TreeNode[], visibleKeys: ReadonlySet<string>): void;
  /** Reveals every row in `groupKey` (used before batch-archiving a capped Inactive group). */
  expandGroupAll(groupKey: string, count: number): void;
  /** Collapses `groupKey` back to `settings.maxVisibleSessions`. */
  collapseGroupBatch(groupKey: string): void;
  /** Session-only list positions kept per node so every copy of a row shows the same rows:
   *  `run-all:<node>` (1 once all running work is listed), `panel-page:<workspace>` and
   *  `panel-batches:<workspace>`. */
  listPages: KeyedStore<number>;
  setListPage(key: string, value: number): void;
  openContextMenu(
    title: string,
    x: number,
    y: number,
    items: readonly ContextMenuItem[],
    details?: ReactNode,
    showDetailsOnWeb?: boolean,
  ): void;
  canDragProjects?: boolean;
  canDragSessions: boolean;
  /** Set only for rows rendered inside an expanded Closed group. */
  inClosedGroup?: boolean;
  /** True while the sidebar search/filter bar is narrowing the visible tree. */
  filtering?: boolean;
  /** True while project headers show up/down buttons instead of their rows. */
  startReorder(): void;
  /** Moves a project one place up (-1) or down (+1). */
  moveProject(key: string, delta: -1 | 1): void;
  /** Each project's place among the projects it can move between (its host's section), keyed by `projectKey`. */
  projectIndex: KeyedStore<ProjectIndexEntry>;
  /** `dy`: how far the pointer moved since the press; `pageY`: where it is now on the page. */
  dragMove(target: DragTarget, dy: number, pageY: number): void;
  /** Drops the dragged item where it is, or cancels the drag when `dy` is null. */
  dragEnd(target: DragTarget, dy: number | null): void;
  /** Keeps the item's view (its whole block) or its head (its own row) for measuring. */
  register(target: DragTarget, part: "item" | "head", node: View | null): void;
  /** Records the item a press started on, the one a drag would move. */
  pressed(target: DragTarget): void;
  /**
   * Wraps a press handler so it does nothing right after a drag: on the web the pointer's release
   * still ends in a click, which would fold or open whatever the drag started on.
   */
  guard<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void;
  /** The group a project's top rows are ordered in. */
  rootGroup(projectKey: string): string;
  /** True while at least one row is selected or explicit multi-select mode is active. */
  selectionActive: boolean;
  /** True for the copy of a pinned row (and its nested rows) drawn in the pinned section. It can
   *  move inside a custom pin group and names its project. Position is all that differs: folds,
   *  pages, groups, marks and counts are read by node key and match the copy under the project. */
  pinnedScope: boolean;
  /** Selected row keys (`true` when selected); toggling one row re-renders only that row. */
  selectedRows: KeyedStore<boolean>;
  /** Handles a row click with optional Ctrl/Cmd/Shift modifiers. Returns true if the row should open. */
  handleRowSelect(key: string, modifiers: SelectionModifiers): boolean;
  /** Explicitly toggles one row's selection (e.g. checkbox click or context menu). */
  toggleSelectRow(key: string, enterMode?: boolean): void;
  /** Keeps the latest live descriptor for a rendered row so batch actions always read fresh state. */
  setRowDescriptor(key: string, descriptor: SelectedRowDescriptor | null): void;
  /** Opens the batch context menu when right-clicking a selected row. */
  openBatchContextMenu(x: number, y: number): void;
  /** Selects these rows and asks to archive them all, as the batch archive does. The rows must be
   *  drawn (their group open) for the dialog to list them. */
  archiveRows(keys: readonly string[]): void;
  /** Unread agents in the row and below it (sub-agents' finished turns included). */
  unreadUnder(nodeKey: string): readonly string[];
  /** Unread agents in the project's rows and below them. */
  unreadInProject(projectKey: string): readonly string[];
  /** Clears these agents' unread marks on their hosts. */
  markRead(agentKeys: readonly string[]): void;
  markUnread(workspace: WorkspaceRef): void;
}


export const NO_NODES: readonly TreeNode[] = [];

export const IDLE_CONTINUES: readonly boolean[] = [false];


export const EMPTY_MID_TRAIL: Trail = { continues: [], last: false };

export const PINNED_GROUP = "pinned";

export interface RunningBadge {
  readonly tabCount?: number;
  readonly count: number;
  readonly entries: readonly RunningEntry[];
  readonly terminals: readonly WorkspaceTerminalRowItem[];
  /** Items doing something now: shells, monitors, running provider sub-agents (not waiting heartbeats). */
  readonly active: number;
  /** Provider sub-agents that failed. */
  readonly failedCount: number;
  readonly scheduledCount: number;
  /** Whether the running rows are shown; the capsule's chevron says so. */
  readonly open: boolean;
  /** Folds or opens them: the row with its nested sessions, or the running rows alone. */
  toggle(): void;
}
