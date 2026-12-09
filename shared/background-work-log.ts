import { z } from "zod";

export const BACKGROUND_WORK_PANEL_ID = "background-work";
export const QUALIFIED_BACKGROUND_WORK_PANEL_ID = "tree-sidebar/background-work";

export const backgroundWorkPanelParams = z.object({
  itemId: z.string().optional(),
});

export type BackgroundWorkPanelParams = z.infer<typeof backgroundWorkPanelParams>;

/**
 * Tab-coalescing identity for `tree-sidebar/background-work` on Paseo 0.20+.
 * Distinct background items under the same agent open in separate tabs, while
 * parameterless opens (and Paseo <= 0.19 fallbacks) coalesce per agent.
 */
export function backgroundWorkPanelIdentity(params: {
  readonly agentId: string;
  readonly itemId?: string;
}): string {
  const itemId = params.itemId?.trim();
  return itemId ? `${params.agentId}:${itemId}` : params.agentId;
}

export const DEFAULT_LOG_SLICE_BYTES = 131_072;
export const MAX_LOG_SLICE_BYTES = 524_288;
export const MAX_LOG_BUFFER_CHARS = 256_000;

export interface LogSlice {
  readonly chunk: string;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly reset: boolean;
  readonly truncatedHead: boolean;
}

export interface LogBufferState {
  readonly text: string;
  readonly truncatedHead: boolean;
}

export const EMPTY_LOG_BUFFER: LogBufferState = {
  text: "",
  truncatedHead: false,
};

// Matches ANSI CSI sequences, OSC sequences (terminated by BEL or ST), and two-byte ESC sequences.
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/**
 * Strips ANSI terminal escapes and folds carriage-return (`\r`) line overwrites (progress bars,
 * spinners) into readable plain text for the log viewer.
 */
export function cleanTerminalOutput(raw: string): string {
  if (!raw) return "";
  const withoutAnsi = raw.replace(ANSI_ESCAPE, "").replace(/\r\n/g, "\n");
  if (!withoutAnsi.includes("\r")) return withoutAnsi;
  return withoutAnsi
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line;
      const overwritten = line.replace(/[^\r]*\r(?!$)/g, "");
      return overwritten.endsWith("\r") ? overwritten.slice(0, -1) : overwritten;
    })
    .join("\n");
}

/** Merges an incremental or reset log slice into the viewer buffer while bounding memory. */
export function appendLogChunk(
  current: LogBufferState,
  update: Pick<LogSlice, "chunk" | "reset" | "truncatedHead">,
  maxChars = MAX_LOG_BUFFER_CHARS,
): LogBufferState {
  const cleaned = cleanTerminalOutput(update.chunk);
  if (!update.reset && cleaned.length === 0) return current;
  let combined = update.reset ? cleaned : current.text + cleaned;
  let truncatedHead = update.reset ? update.truncatedHead : current.truncatedHead;
  if (combined.length > maxChars) {
    const start = combined.length - maxChars;
    const nextLine = combined.indexOf("\n", start);
    combined = nextLine !== -1 && nextLine - start < 512 ? combined.slice(nextLine + 1) : combined.slice(start);
    truncatedHead = true;
  }
  if (combined === current.text && truncatedHead === current.truncatedHead) return current;
  return { text: combined, truncatedHead };
}

/** Formats a millisecond schedule interval (`30s`, `5m`, `1h 30m`, `1d`). */
export function formatCadenceInterval(everyMs: number): string {
  const seconds = Math.max(1, Math.round(everyMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
