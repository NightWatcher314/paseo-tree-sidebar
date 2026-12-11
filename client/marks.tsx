// Row marks shared by the tree and the free chat section.
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Text, View } from "react-native";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import type { WorktreeInfo } from "../shared/project-rpc";
import { ROW, TITLE_LINE, worktreeColor, type Bucket, type Palette, type WorktreeBadgeSpec } from "./look";
import { providerMark } from "./provider-icons";
import { sidebarText } from "./sidebar-strings";

// ── Status mark: same geometry as Paseo's own sidebar ──────────────────

// Every running row turns with one shared value and one shared interpolation: one animation loop
// and zero per-render native interpolation allocations however many sessions run.
let SPIN: {
  value: Animated.Value;
  rotate: Animated.AnimatedInterpolation<string>;
  users: number;
  loop: Animated.CompositeAnimation | null;
} | null = null;
const sharedSpin = () => {
  if (!SPIN) {
    const value = new Animated.Value(0);
    SPIN = {
      value,
      rotate: value.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }),
      users: 0,
      loop: null,
    };
  }
  return SPIN;
};

let STILL_ROTATE: Animated.AnimatedInterpolation<string> | null = null;
const sharedStillRotate = () =>
  (STILL_ROTATE ??= new Animated.Value(0.125).interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }));

let reduceMotionValue = false;
let reduceMotionCleanup: (() => void) | null = null;
const reduceMotionListeners = new Set<() => void>();

function subscribeReduceMotion(listener: () => void): () => void {
  if (reduceMotionListeners.size === 0) {
    let live = true;
    const update = (value: boolean) => {
      if (!live || reduceMotionValue === value) return;
      reduceMotionValue = value;
      for (const fn of [...reduceMotionListeners]) fn();
    };
    AccessibilityInfo.isReduceMotionEnabled?.().then(update, () => {});
    const subscription = AccessibilityInfo.addEventListener?.("reduceMotionChanged", update);
    reduceMotionCleanup = () => {
      live = false;
      subscription?.remove?.();
    };
  }
  reduceMotionListeners.add(listener);
  return () => {
    reduceMotionListeners.delete(listener);
    if (reduceMotionListeners.size === 0) {
      reduceMotionCleanup?.();
      reduceMotionCleanup = null;
    }
  };
}

const getReduceMotionSnapshot = () => reduceMotionValue;
const getReduceMotionServerSnapshot = () => false;

/** True while the system asks for reduced motion; shared across all rows via one listener. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribeReduceMotion, getReduceMotionSnapshot, getReduceMotionServerSnapshot);
}

/** Running: a dot with a quarter arc turning on a faint track, one turn per 900ms. */
function StatusRing({ color }: { color: string }) {
  const reduceMotion = useReduceMotion();
  const shared = sharedSpin();
  useEffect(() => {
    if (reduceMotion) return;
    shared.users += 1;
    if (!shared.loop) {
      shared.value.setValue(0);
      shared.loop = Animated.loop(
        Animated.timing(shared.value, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: Platform.OS !== "web" }),
      );
      shared.loop.start();
    }
    return () => {
      shared.users -= 1;
      if (shared.users === 0 && shared.loop) {
        shared.loop.stop();
        shared.loop = null;
      }
    };
  }, [reduceMotion, shared]);
  const rotate = reduceMotion ? sharedStillRotate() : shared.rotate;
  const circle = { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5 } as const;
  return (
    <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
      <View style={{ ...circle, position: "absolute", borderColor: color, opacity: 0.3 }} />
      <Animated.View style={{ position: "absolute", width: 12, height: 12, transform: [{ rotate }] }}>
        <View style={{ ...circle, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />
      </Animated.View>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
    </View>
  );
}

// Paseo 0.21 waiting mark: a still 10px circle stroked with eight equal dashes (no center dot).
const WAITING_RING_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none">' +
  '<circle cx="6" cy="6" r="4.25" stroke="currentColor" stroke-width="1.5" stroke-dasharray="1.669 1.669" transform="rotate(-90 6 6)"/>' +
  "</svg>";

const STATUS_LABEL = {
  needs_input: "statusNeedsInput",
  failed: "statusFailed",
  running: "statusRunning",
  waiting: "statusWaiting",
  attention: "statusAttention",
  done: "statusDone",
} as const satisfies Record<Bucket, string>;

export function StatusMark({ bucket, p }: { bucket: Bucket; p: Palette }) {
  // Read out like Paseo's own sidebar does ("waiting for review" and so on), not left silent.
  const { t } = useTranslation(sidebarText);
  let mark: ReactNode;
  if (bucket === "running") mark = <StatusRing color={p.running} />;
  else if (bucket === "waiting") {
    mark = (
      <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
        <Icon icon={{ svg: WAITING_RING_SVG }} size={12} color={p.running} />
      </View>
    );
  } else if (bucket === "needs_input") mark = <Icon name="CircleAlert" size={12} color={p.warning} />;
  else {
    const color = bucket === "failed" ? p.danger : bucket === "attention" ? p.success : p.idle;
    mark = (
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: color,
          opacity: bucket === "done" ? 0.3 : 1,
        }}
      />
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={t(STATUS_LABEL[bucket])}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      {mark}
    </View>
  );
}

export function isAgentTurnActive(status: PluginAgentSnapshot["status"]) {
  return status === "running" || status === "initializing";
}

/**
 * A row's state. A sub-agent's "finished" is not unread: the agent that started it takes its
 * result, so only failures, questions, running turns, and waiting work surface from below.
 */
export function agentBucket(
  a: Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason"> & {
    readonly parentAgent: unknown;
    readonly backgroundWork?: { readonly count: number } | null;
  },
  hasPendingPermission = false,
): Bucket {
  if (a.status === "error" || a.attentionReason === "error") return "failed";
  if (hasPendingPermission || (a.requiresAttention && a.attentionReason === "permission")) return "needs_input";
  if (isAgentTurnActive(a.status)) return "running";
  if ((a.backgroundWork?.count ?? 0) > 0) return "waiting";
  if (a.requiresAttention && a.attentionReason === "finished" && a.parentAgent === null) return "attention";
  return "done";
}

/**
 * Paseo's workspace indicator with its "attention" kept only when the row's own agent is unread:
 * Paseo also raises it for a finished sub-agent there, which `agentBucket` leaves quiet. Unread
 * rows further down still show through the folded row's own summary.
 */
export function workspaceIndicator(indicator: Bucket | null | undefined, rootBucket: Bucket | null | undefined): Bucket | null {
  if (indicator === "attention") return rootBucket === "attention" ? "attention" : null;
  return indicator ?? null;
}

/** The provider's own mark, as on Paseo's agent tabs; Paseo 0.20+ host icon or generic bot as fallback. */
export function ProviderMark({ provider, hostId, p }: { provider: string; hostId?: string; p: Palette }) {
  const mark = providerMark(provider);
  return (
    <View
      accessible
      accessibilityLabel={provider}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      {mark ? (
        <Icon icon={{ svg: mark.svg }} size={15} color={mark.color ?? p.muted} />
      ) : ProviderIcon ? (
        <ProviderIcon provider={provider} hostId={hostId} size={15} color={p.muted} />
      ) : (
        <Icon name="Bot" size={14} color={p.muted} />
      )}
    </View>
  );
}

/** States worth surfacing on a folded row, most urgent first. "done" is never surfaced. */
export const URGENT: readonly Bucket[] = ["needs_input", "failed", "running", "waiting", "attention"];

/** The most urgent of several states; "done" when none is urgent. */
export function mostUrgent(...buckets: readonly (Bucket | null | undefined)[]): Bucket {
  for (const level of URGENT) if (buckets.includes(level)) return level;
  return "done";
}

// ── Worktree badge ─────────────────────────────────────────────────────

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

/**
 * The branch a session works on and, for a linked worktree, the worktree's folder, in the color
 * every session of that worktree shares. `spec` comes from `worktreeBadge`. Long names are cut; the
 * full branch and path are in the tooltip and the accessibility label.
 */
export function WorktreeBadge({ info, spec, p }: { info: GitWorktree; spec: WorktreeBadgeSpec; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const linked = spec.tone === "linked";
  const color = linked ? worktreeColor(p, info.worktreePath) : p.muted;
  const branch = spec.detached ? t("worktreeDetached", { head: spec.label }) : spec.label;
  const label = spec.folder ? t("worktreeLinked", { folder: spec.folder, branch }) : t("worktreeMain", { branch });
  // react-native-web drops `title` and the plugin SDK has no tooltip, so the full path is only
  // in the accessibility label.
  const full = `${label}. ${t("worktreePath", { path: info.worktreePath })}`;
  return (
    <View
      accessible
      accessibilityLabel={full}
      // Never wider than the row: the branch (or the word "detached") gives way first, then the chip.
      style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0, maxWidth: "100%", overflow: "hidden" }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name={linked ? "FolderGit2" : "GitBranch"} size={12} color={color} />
      </View>
      {spec.detached ? (
        // The hash tells detached rows apart, so it never shrinks; the word before it may be cut.
        <>
          <Text numberOfLines={1} style={{ flexShrink: 0, color, fontSize: 12, opacity: linked ? 1 : 0.8 }}>
            {spec.label}
          </Text>
          <Text numberOfLines={1} style={{ flexShrink: 4, minWidth: 0, color, fontSize: 12, opacity: 0.7 }}>
            {t("worktreeDetached", { head: "" }).trim()}
          </Text>
        </>
      ) : (
        <Text numberOfLines={1} style={{ flexShrink: 4, minWidth: 0, color, fontSize: 12, opacity: linked ? 1 : 0.8 }}>
          {spec.label}
        </Text>
      )}
      {spec.folder ? (
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            minWidth: 24,
            maxWidth: 112,
            color,
            fontSize: 11,
            paddingHorizontal: 5,
            borderRadius: 4,
            borderWidth: 1,
            borderColor: color,
            opacity: 0.85,
          }}
        >
          {spec.folder}
        </Text>
      ) : null}
    </View>
  );
}

/** The badge as quiet text for a two-line row's second line: the icon in the worktree's color, the branch in muted text, no folder. */
export function WorktreeBranchText({ info, spec, p }: { info: GitWorktree; spec: WorktreeBadgeSpec; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const linked = spec.tone === "linked";
  const branch = spec.detached ? t("worktreeDetached", { head: spec.label }) : spec.label;
  const label = spec.folder ? t("worktreeLinked", { folder: spec.folder, branch }) : t("worktreeMain", { branch });
  return (
    <View
      accessible
      accessibilityLabel={`${label}. ${t("worktreePath", { path: info.worktreePath })}`}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name={linked ? "FolderGit2" : "GitBranch"} size={11} color={linked ? worktreeColor(p, info.worktreePath) : p.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: p.muted, fontSize: 11.5, lineHeight: 16 }}>
        {branch}
      </Text>
    </View>
  );
}

/**
 * The badge cut to its icon, on the title line (after the title) of a row whose row above shows the full badge for the
 * same checkout. "No badge" keeps meaning the default branch of the main checkout; this mark says
 * "same as above". Screen readers get the full badge text.
 */
export function WorktreeMark({ info, spec, p }: { info: GitWorktree; spec: WorktreeBadgeSpec; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const linked = spec.tone === "linked";
  const color = linked ? worktreeColor(p, info.worktreePath) : p.muted;
  const branch = spec.detached ? t("worktreeDetached", { head: spec.label }) : spec.label;
  const label = spec.folder ? t("worktreeLinked", { folder: spec.folder, branch }) : t("worktreeMain", { branch });
  return (
    <View
      accessible
      accessibilityLabel={`${label}. ${t("worktreePath", { path: info.worktreePath })}`}
      style={{ height: TITLE_LINE, justifyContent: "center", flexShrink: 0 }}
    >
      <Icon name={linked ? "FolderGit2" : "GitBranch"} size={12} color={color} />
    </View>
  );
}

/**
 * A thin bar on a row's left edge, in its worktree's color, so sessions of one worktree line up.
 * Where the row drawn above or below is in the same checkout, the bar reaches the row's edge (and
 * across the gap below), so a run of rows reads as one unbroken line instead of dashes.
 */
export function WorktreeBar({ info, lane, p }: { info: GitWorktree; lane: { joinAbove: boolean; joinBelow: boolean } | null; p: Palette }) {
  const up = lane?.joinAbove ?? false;
  const down = lane?.joinBelow ?? false;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 2,
        top: up ? 0 : 6,
        bottom: down ? -ROW.gap : 6,
        width: 3,
        borderTopLeftRadius: up ? 0 : 2,
        borderTopRightRadius: up ? 0 : 2,
        borderBottomLeftRadius: down ? 0 : 2,
        borderBottomRightRadius: down ? 0 : 2,
        backgroundColor: worktreeColor(p, info.worktreePath),
        opacity: 0.8,
      }}
    />
  );
}
