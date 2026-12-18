import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { MAX_LOG_SLICE_BYTES } from "./background-work-log";
import { projectHostIdSchema } from "./project-rpc";

/** Longest agent name the sidebar sends; the dialog caps input at the same length. */
export const MAX_AGENT_NAME_LENGTH = 80;

/**
 * Renames an agent on the daemon this plugin runs in. Paseo's daemon and CLI can rename agents
 * (`paseo agent update --name`), but the plugin SDK's agent handle has no call for it yet, so the
 * server runs the CLI. Other hosts' agents are refused rather than renamed on the wrong daemon.
 */
export const renameAgent = defineRpc({
  name: "agent.rename",
  input: z.object({
    agentId: z.string().min(1).max(256),
    hostId: projectHostIdSchema,
    name: z.string().trim().min(1).max(MAX_AGENT_NAME_LENGTH),
  }),
  output: z.object({ ok: z.literal(true) }),
});

export const MAX_MARK_READ_AGENTS = 500;

/** Clears unread marks on the local daemon or a host it has connected. */
export const markAgentsRead = defineRpc({
  name: "agent.mark-read",
  input: z.object({
    hostId: projectHostIdSchema,
    agentIds: z.array(z.string().min(1).max(256)).min(1).max(MAX_MARK_READ_AGENTS),
  }),
  output: z.object({ done: z.boolean() }),
});

// Paseo selects the most recently updated eligible root agent in this workspace.
export const markWorkspaceUnread = defineRpc({
  name: "workspace.mark-unread",
  input: z.object({ hostId: projectHostIdSchema, workspaceId: z.string().min(1).max(256) }),
  output: z.object({ done: z.boolean() }),
});

export const providerSubagentSchema = z.object({
  id: z.string().min(1),
  parentAgentId: z.string().min(1),
  parentSubagentId: z.string().nullable().optional(),
  provider: z.string().min(1),
  title: z.string().nullable(),
  description: z.string().nullable(),
  subtitle: z.string().nullable().optional(),
  status: z.enum(["running", "completed", "failed", "canceled"]),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** Lists running and failed provider sub-agents for one host at a time. */
export const listProviderSubagents = defineRpc({
  name: "agent.provider-subagents.list",
  input: z.object({
    hostId: projectHostIdSchema,
    parentAgentIds: z.array(z.string().min(1).max(256)).min(1).max(200),
  }),
  output: z.object({
    done: z.boolean(),
    subagents: z.record(z.string(), z.array(providerSubagentSchema)),
  }),
});

/** A host-wide lookup, restricted to agents with live background work. Never send prompts or run history. */
export const listHeartbeats = defineRpc({
  name: "agent.heartbeats.list",
  input: z.object({ hostId: projectHostIdSchema, agentIds: z.array(z.string().min(1).max(256)).min(1) }),
  output: z.object({
    done: z.boolean(),
    items: z.array(z.object({
      agentId: z.string(), itemId: z.string(), name: z.string().nullable(),
      createdAt: z.string(), nextRunAt: z.string().nullable(),
    })),
  }),
});

export type HeartbeatTime = z.infer<typeof listHeartbeats.output>["items"][number];

export const backgroundWorkLogSliceSchema = z.object({
  chunk: z.string(),
  nextOffset: z.number().int().min(0),
  totalBytes: z.number().int().min(0),
  reset: z.boolean(),
  truncatedHead: z.boolean(),
});

export const heartbeatRunSchema = z.object({
  id: z.string(),
  scheduledFor: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  status: z.enum(["running", "failed", "succeeded"]),
  output: z.string().nullable(),
  error: z.string().nullable(),
});

export type HeartbeatRun = z.infer<typeof heartbeatRunSchema>;

export const heartbeatDetailsSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  prompt: z.string(),
  status: z.enum(["active", "paused", "completed"]),
  cadence: z.discriminatedUnion("type", [
    z.object({ type: z.literal("every"), everyMs: z.number() }),
    z.object({ type: z.literal("cron"), expression: z.string(), timezone: z.string().optional() }),
  ]),
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  runs: z.array(heartbeatRunSchema),
});

export type HeartbeatDetails = z.infer<typeof heartbeatDetailsSchema>;

export const backgroundWorkInspectOutputSchema = z.object({
  done: z.boolean(),
  provider: z.string().nullable(),
  source: z.enum(["output-file", "heartbeat", "none"]),
  log: backgroundWorkLogSliceSchema.nullable(),
  heartbeat: heartbeatDetailsSchema.nullable(),
});

export type BackgroundWorkInspectOutput = z.infer<typeof backgroundWorkInspectOutputSchema>;

/**
 * Reads live output or schedule run history for one background-work item on this plugin's own host:
 * - Claude Code background `shell` / `monitor`: incremental byte slices from `tasks/<taskId>.output`
 * - Daemon `heartbeat:<scheduleId>`: schedule prompt, cadence and run history via `scheduleInspect`
 * Other hosts return `done: false` without touching any remote daemon or file.
 */
export const inspectBackgroundWork = defineRpc({
  name: "agent.background-work.inspect",
  input: z.object({
    hostId: projectHostIdSchema,
    agentId: z.string().min(1).max(256),
    itemId: z.string().min(1).max(512),
    offset: z.number().int().min(0).optional(),
    maxBytes: z.number().int().min(1024).max(MAX_LOG_SLICE_BYTES).optional(),
  }),
  output: backgroundWorkInspectOutputSchema,
});

/**
 * Agent metadata key under which the sidebar kept when an agent was pinned (ISO time), before
 * 0.8.2. Pins now live in the sidebar state; the server moves these once and clears them.
 */
export const AGENT_PINNED_AT = "tree-sidebar.pinnedAt";
/** The same, written when the plugin was named Atrium. */
export const LEGACY_AGENT_PINNED_AT = "atrium.pinnedAt";

const pinTime = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

export function agentPinnedAt(metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  return pinTime(metadata?.[AGENT_PINNED_AT]) ?? pinTime(metadata?.[LEGACY_AGENT_PINNED_AT]);
}
