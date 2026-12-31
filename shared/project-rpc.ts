import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Project host namespace, independent of the daemon storing this sidebar's preferences. */
export const projectHostIdSchema = z.string().min(1).max(256).regex(/^\S+$/);

/** Sidebar visibility only; these RPCs never remove Paseo projects or archive sessions. */
export const hiddenProjectSchema = z.object({ hostId: projectHostIdSchema, projectId: z.string().min(1) });
export type HiddenProject = z.infer<typeof hiddenProjectSchema>;
export const projectVisibilityInputSchema = z.object({
  projectId: z.string().min(1),
  // Optional for older clients' type compatibility only: the server rejects omission.
  // The project's host, not the current RPC host. Offline and other-host projects are allowed.
  hostId: projectHostIdSchema.optional(),
});
const visibilityOutput = z.object({ ok: z.literal(true), hiddenProjects: z.array(hiddenProjectSchema) });
export const hideProject = defineRpc({ name: "project.hide", input: projectVisibilityInputSchema, output: visibilityOutput });
export const unhideProject = defineRpc({ name: "project.unhide", input: projectVisibilityInputSchema, output: visibilityOutput });

/** @deprecated Use hideProject. Kept as a safe sidebar-hide alias for older clients. */
export const removeProject = defineRpc({ name: "project.remove", input: projectVisibilityInputSchema, output: visibilityOutput });

/**
 * Removes the project from Paseo itself, as Paseo's own "Remove project" does: its sessions are
 * archived (running ones stop), its terminals close and the project is forgotten. Folders on
 * disk stay. Only projects on this plugin's own host; it also drops the project from the hidden list.
 */
export const deleteProject = defineRpc({
  name: "project.delete",
  input: z.object({ projectId: z.string().min(1), hostId: projectHostIdSchema }),
  output: z.object({
    ok: z.literal(true),
    removedWorkspaces: z.number().int().nonnegative(),
    hiddenProjects: z.array(hiddenProjectSchema),
  }),
});

export const EMPTY_PROJECT_BATCH_SIZE = 12;

/** A separate method keeps an older daemon from interpreting cleanup as unconditional deletion. */
export const deleteEmptyProjects = defineRpc({
  name: "project.delete.empty",
  input: z.object({
    hostId: projectHostIdSchema,
    projects: z.array(z.object({ projectId: z.string().min(1), rootPath: z.string().min(1) })).min(1).max(EMPTY_PROJECT_BATCH_SIZE),
  }),
  output: z.object({
    removed: z.number().int().nonnegative(),
    failures: z.array(z.object({ projectId: z.string(), message: z.string() })),
    hiddenProjects: z.array(hiddenProjectSchema).optional(),
    stopped: z.enum(["timeout", "ownership", "disconnected"]).optional(),
    unconfirmedProjectId: z.string().optional(),
    archivedWorkspaces: z.object({ projectId: z.string(), ids: z.array(z.string()) }).optional(),
  }),
});
export type EmptyProjectResult = z.infer<typeof deleteEmptyProjects.output>;

/** A host-scoped key; project ids alone can collide across connected hosts. */
export const hiddenProjectKey = (hostId: string, projectId: string): string => JSON.stringify([hostId, projectId]);

export const worktreeInfoSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("git"),
    worktreePath: z.string(),
    mainWorktreePath: z.string(),
    isMain: z.boolean(),
    branch: z.string().nullable(),
    defaultBranch: z.string().nullable(),
    head: z.string().nullable(),
    detached: z.boolean(),
  }),
]);
export type WorktreeInfo = z.infer<typeof worktreeInfoSchema>;

export const MAX_WORKTREE_CWDS = 64;
export const projectWorktreesInputSchema = z.object({
  cwds: z.array(z.string()).max(MAX_WORKTREE_CWDS),
  /** Bypass the short server cache for targeted refreshes after a session switch or turn end. */
  fresh: z.boolean().optional(),
});
export const projectWorktreesOutputSchema = z.object({
  // The answering daemon's Paseo host id (agent and workspace refs carry it as `hostId`). Paths
  // only mean something on that host. Null when the daemon cannot tell; absent from older servers.
  hostId: z.string().min(1).nullable().default(null),
  // Zod records discard "__proto__". Validate entries so even that cwd is echoed verbatim.
  worktrees: z.preprocess(
    (value) => value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : undefined,
    z.array(z.tuple([z.string(), worktreeInfoSchema])).transform((entries) => Object.fromEntries(entries)),
  ),
});
export type ProjectWorktreesInput = z.infer<typeof projectWorktreesInputSchema>;
export type ProjectWorktreesOutput = z.infer<typeof projectWorktreesOutputSchema>;

/** Key of a session folder in the sidebar's worktree map: paths only mean something on one host. */
export function worktreeKey(hostId: string, cwd: string): string {
  return `${hostId}\u0000${cwd}`;
}

/**
 * Which checkout a session works in, as far as its badge tells: the host, the worktree folder and
 * what is checked out there. Two sessions with the same key show the same badge.
 */
export function checkoutKey(hostId: string, info: Extract<WorktreeInfo, { kind: "git" }>): string {
  return JSON.stringify([hostId, info.worktreePath, info.detached ? (info.head ?? "") : (info.branch ?? info.head ?? "")]);
}

export const projectWorktrees = defineRpc({
  name: "project.worktrees",
  input: projectWorktreesInputSchema,
  output: projectWorktreesOutputSchema,
});
