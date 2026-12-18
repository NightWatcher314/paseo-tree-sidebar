// Row marks shared by the tree and the free chat section.
import { useSidebarVisible } from "./sidebar/view-visibility";
import { useEffect, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import type { Activity, ActivityMark } from "../shared/workspace-activity";
import type { WorktreeInfo } from "../shared/project-rpc";
import { isDark, ROW, TITLE_LINE, worktreeColor, type Bucket, type Palette, type WorktreeBadgeSpec } from "./look";
import type { HostIcon } from "../shared/sidebar-settings";
import { providerColor } from "./provider-icons";
import { sidebarText } from "./sidebar-strings";

export { agentBucket, isAgentTurnActive } from "../shared/session-status";

const HOST_TINTS = {
  Laptop: ["#356bc3", "#87b4ff"],
  Cpu: ["#168269", "#60d2ac"],
  Bot: ["#7953bc", "#c1a3ff"],
  SquareTerminal: ["#ab6323", "#f6b567"],
} as const;

/** The same mark in the host section, filter menu and active filter. */
export function HostMark({ name = "Server", size, p }: { name?: HostIcon; size: number; p: Palette }) {
  const color = name === "Server" ? p.muted : HOST_TINTS[name][isDark(p.background) ? 1 : 0];
  return <Icon name={name} size={size} color={color} />;
}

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

/** The capsule uses a smaller ring without the session mark’s center dot. */
export function StatusRing({ color, hollow = false }: { color: string; hollow?: boolean }) {
  const visible = useSidebarVisible();
  const reduceMotion = useReduceMotion();
  const shared = sharedSpin();
  useEffect(() => {
    if (!visible || reduceMotion) return;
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
  }, [visible, reduceMotion, shared]);
  const rotate = reduceMotion ? sharedStillRotate() : shared.rotate;
  const size = hollow ? 10 : 12;
  const circle = { width: size, height: size, borderRadius: size / 2, borderWidth: 1.5 } as const;
  return (
    <View style={{ width: size + 2, height: size + 2, alignItems: "center", justifyContent: "center" }}>
      <View style={{ ...circle, position: "absolute", borderColor: color, opacity: 0.3 }} />
      <Animated.View style={{ position: "absolute", width: size, height: size, transform: [{ rotate }] }}>
        <View style={{ ...circle, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />
      </Animated.View>
      {!hollow && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />}
    </View>
  );
}

export const STATUS_LABEL = {
  needs_input: "statusNeedsInput",
  failed: "statusFailed",
  running: "statusRunning",
  waiting: "statusWaiting",
  attention: "statusAttention",
  done: "statusDone",
} as const satisfies Record<Bucket, string>;

/** Filter chips use a still running dot so a selected filter never signals live activity. */
export function StatusGlyph({ bucket, p, compact = false }: { bucket: Bucket; p: Palette; compact?: boolean }) {
  if (bucket === "running" && !compact) return <StatusRing color={p.running} />;
  if (bucket === "waiting") return <Icon name="Clock" size={compact ? 12 : 14} color={p.muted} />;
  if (bucket === "needs_input") return <Icon name="CircleAlert" size={12} color={p.warning} />;
  if (bucket === "failed") return <Icon name="CircleX" size={13} color={p.danger} />;
  if (bucket === "done") return null;
  const color = bucket === "running" ? p.running : p.success;
  return (
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, opacity: 1 }} />
  );
}

export function StatusMark({ bucket, p }: { bucket: Bucket; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (bucket === "done") return null;
  return (
    <View
      accessible
      accessibilityLabel={t(STATUS_LABEL[bucket])}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      <StatusGlyph bucket={bucket} p={p} />
    </View>
  );
}

/** Shared alert glyphs use the same hues in rows and aggregate headers. */
export function CountedMark({ mark, p, showCount = mark.count > 1, fontSize = 11 }: {
  mark: ActivityMark; p: Palette; showCount?: boolean; fontSize?: number;
}) {
  const { bucket, count } = mark;
  const color = bucket === "needs_input" ? p.warning : bucket === "failed" ? p.danger : p.muted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, minWidth: 12, height: TITLE_LINE, justifyContent: "center" }}>
      <StatusGlyph bucket={bucket} p={p} />
      {showCount ?
        <Text numberOfLines={1} style={{ fontSize, color, fontVariant: ["tabular-nums"] }}>{count}</Text> : null}
    </View>
  );
}

export function WorkspaceActivityMark({ activity, p }: { activity: Activity; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const label = activity.map(({ bucket, count }) =>
    t("workspaceStatusCount", { n: count, status: t(STATUS_LABEL[bucket]) })).join(" · ");
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      {activity.map((mark) => <CountedMark key={mark.bucket} mark={mark} p={p} />)}
    </View>
  );
}

/** The provider's own mark, delegated to Paseo's native ProviderIcon with optional brand tint. */
export function ProviderMark({ provider, hostId, p }: { provider: string; hostId?: string; p: Palette }) {
  return (
    <View
      accessible
      accessibilityLabel={provider}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      <ProviderIcon provider={provider} hostId={hostId} size={15} color={providerColor(provider) ?? p.muted} />
    </View>
  );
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
