// The settings screen's live preview: a small made-up sidebar drawn with the same marks, capsule,
// pins and hover buttons as the tree, following every setting that changes how the tree looks.
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  computeGeometry,
  effectiveOlderScope,
  type SidebarGeometry,
  type SidebarSettings,
} from "../../shared/sidebar-settings";
import { selectionColors, type Bucket, type Palette } from "../look";
import { ProviderMark, StatusMark } from "../marks";
import { HOVER_ICON, SUB_LINE, SubLine } from "../tree/row";
import { shortCount } from "../../shared/sidebar-logic";
import { chatText } from "../chat-strings";
import { sidebarText } from "../sidebar-strings";
import { extText } from "./ext-strings";

interface Capsule {
  readonly busy?: number;
  readonly needs?: number;
  readonly total: number;
  readonly open: boolean;
}

interface PreviewRow {
  readonly key: string;
  readonly depth: number;
  readonly label: string;
  /** A provider logo, or a plain icon for running work and fold groups. */
  readonly provider?: string;
  readonly icon?: string;
  readonly active?: boolean;
  readonly hovered?: boolean;
  readonly muted?: boolean;
  readonly status?: Bucket;
  readonly capsule?: Capsule;
  readonly badge?: boolean;
  readonly levelPin?: boolean;
  readonly topPin?: boolean;
  readonly chip?: string;
  readonly detail?: string;
  readonly badges?: readonly { readonly text: string; readonly color: string }[];
  readonly diff?: { readonly additions: number; readonly deletions: number };
}

const PREVIEW_RUNNING: readonly PreviewRow[] = [
  { key: "shell", depth: 2, label: "npm test", icon: "SquareTerminal", muted: true, detail: "2m" },
  { key: "watch", depth: 2, label: "tsc --watch", icon: "SquareTerminal", muted: true, detail: "5m" },
  { key: "lint", depth: 2, label: "eslint", icon: "SquareTerminal", muted: true, detail: "18s" },
];

const PREVIEW_TOTAL_SESSIONS = 10;

export function LivePreview({
  settings,
  p,
  collapsible = false,
  defaultExpanded = true,
}: {
  settings: SidebarSettings;
  p: Palette;
  collapsible?: boolean;
  defaultExpanded?: boolean;
}) {
  const { t } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const { t: tc } = useTranslation(chatText);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const open = !collapsible || expanded;
  const g = computeGeometry(settings);
  const folded = settings.defaultCollapseSubagents;
  const olderScope = effectiveOlderScope(settings);

  const visibleRunning = settings.showRunningItems ? PREVIEW_RUNNING.slice(0, settings.maxRunningRows) : [];
  const hiddenRunning = settings.showRunningItems ? Math.max(0, PREVIEW_RUNNING.length - visibleRunning.length) : 0;
  const hiddenSessions =
    settings.maxVisibleSessions > 0 && settings.maxVisibleSessions < PREVIEW_TOTAL_SESSIONS
      ? PREVIEW_TOTAL_SESSIONS - settings.maxVisibleSessions
      : 0;
  const hiddenUnread = Math.min(2, hiddenSessions);

  const pinned: PreviewRow[] = settings.showPinnedSection
    ? [{ key: "pinned", depth: 0, label: t("previewPinned"), provider: "codex", topPin: true, chip: t("previewProject"), status: "done" }]
    : [];
  const project: PreviewRow[] = [
    ...(settings.showPinnedSection && !settings.pinnedLeaveProject
      ? [{ key: "pinned-in-project", depth: 0, label: t("previewPinned"), provider: "codex", topPin: true, status: "done" } satisfies PreviewRow]
      : []),
    {
      key: "parent",
      depth: 0,
      label: t("previewParent"),
      provider: "claude",
      status: "running",
      diff: { additions: 142, deletions: 38 },
      capsule: { busy: 1, total: settings.showRunningItems ? 2 + PREVIEW_RUNNING.length : 2, open: true },
    },
    { key: "active", depth: 1, label: t("previewActive"), provider: "claude", active: true, badge: true, levelPin: true, status: "done" },
    { key: "deep", depth: 2, label: t("previewDeep"), provider: "codex", status: "running" },
    ...visibleRunning,
    ...(hiddenRunning > 0
      ? [{ key: "running-more", depth: 2, label: t("runningMore", { n: hiddenRunning }), icon: "Ellipsis", muted: true } satisfies PreviewRow]
      : []),
    { key: "hover", depth: 0, label: t("previewHover"), provider: "codex", hovered: true, status: "done" },
    {
      key: "folded",
      depth: 0,
      label: t("previewFolded"),
      provider: "claude",
      status: "needs_input",
      capsule: { needs: 1, total: 2, open: !folded },
    },
    ...(!folded
      ? [
          { key: "folded-a", depth: 1, label: t("previewWaiting"), provider: "claude", status: "needs_input" } satisfies PreviewRow,
          { key: "folded-b", depth: 1, label: t("previewFinished"), provider: "codex", status: "attention" } satisfies PreviewRow,
        ]
      : []),
    ...(hiddenSessions > 0
      ? [
          {
            key: "more",
            depth: 0,
            label: t("sessionsMore", { n: hiddenSessions }),
            icon: "Ellipsis",
            muted: true,
            badges: hiddenUnread > 0 ? [{ text: t("sessionsHiddenUnread", { n: hiddenUnread }), color: p.accent }] : undefined,
          } satisfies PreviewRow,
        ]
      : []),
    // Empty workspaces always fold here; quiet sessions too when the setting covers every project.
    {
      key: "inactive",
      depth: 0,
      label: ts("inactiveGroup", { n: olderScope === "all" ? 4 : 1 }),
      detail: olderScope === "all" ? t("olderPreviewDetail", { n: settings.olderAfterDays }) : undefined,
      icon: "ChevronRight",
      muted: true,
    },
  ];
  const general: PreviewRow[] = [
    { key: "chat", depth: 0, label: t("previewChat"), provider: "claude", status: "done" },
    ...(olderScope !== "off"
      ? [
          {
            key: "chat-older",
            depth: 0,
            label: ts("inactiveGroup", { n: 6 }),
            detail: t("olderPreviewDetail", { n: settings.olderAfterDays }),
            icon: "ChevronRight",
            muted: true,
          } satisfies PreviewRow,
        ]
      : []),
  ];

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: p.guide,
        backgroundColor: p.background,
        padding: 10,
      }}
    >
      {collapsible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? t("previewHide") : t("previewShow")}
          accessibilityState={{ expanded: open }}
          onPress={() => setExpanded((prev) => !prev)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: open ? 8 : 0,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <Icon name="Eye" size={13} color={p.muted} />
            <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600" }}>{t("previewHeading")}</Text>
            {!open ? (
              <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11, flexShrink: 1 }}>
                · {t("previewCollapsedHint")}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Text style={{ color: p.muted, fontSize: 11 }}>{open ? t("previewHide") : t("previewShow")}</Text>
            <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={p.muted} />
          </View>
        </Pressable>
      ) : (
        <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600", marginBottom: 6 }}>{t("previewHeading")}</Text>
      )}
      {open ? (
        <>
          {pinned.length > 0 ? (
            <View style={{ paddingBottom: 6, marginBottom: Math.max(4, g.projectBlockGap - 2), borderBottomWidth: 1, borderBottomColor: p.guide }}>
              {pinned.map((row) => (
                <PreviewRowView key={row.key} row={row} settings={settings} g={g} p={p} guides={false} />
              ))}
            </View>
          ) : null}
          {settings.showHostHeaders ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8, marginBottom: 4 }}>
              <Icon name="Server" size={12} color={p.muted} />
              <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600", letterSpacing: 0.4 }}>{t("previewHost")}</Text>
            </View>
          ) : null}
          <ProjectHeader label={t("previewProject")} g={g} p={p} />
          {project.map((row) => (
            <PreviewRowView key={row.key} row={row} settings={settings} g={g} p={p} />
          ))}
          {settings.showGeneral ? (
            <>
              <View style={{ height: g.projectBlockGap }} />
              <ProjectHeader label={tc("title")} g={g} p={p} />
              {general.map((row) => (
                <PreviewRowView key={row.key} row={row} settings={settings} g={g} p={p} />
              ))}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function ProjectHeader({ label, g, p }: { label: string; g: SidebarGeometry; p: Palette }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        paddingLeft: 8,
        paddingRight: 8,
        minHeight: g.rowMinHeight,
        marginBottom: g.projectGapBelow,
      }}
    >
      <Icon name="ChevronDown" size={14} color={p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: g.titleFontSize, fontWeight: "600" }}>
        {label}
      </Text>
      <Icon name="Plus" size={14} color={p.muted} />
    </View>
  );
}

function PreviewRowView({
  row,
  settings,
  g,
  p,
  guides = true,
}: {
  row: PreviewRow;
  settings: SidebarSettings;
  g: SidebarGeometry;
  p: Palette;
  guides?: boolean;
}) {
  const sel = selectionColors(p, settings.selectionStyle);
  const active = row.active === true;
  const showBorder = active && sel.borderColor !== "transparent";
  // Pinned rows sit one step left, as in the tree: no project rail above them.
  const left = guides ? g.slotX(row.depth) : g.slotX(row.depth) - g.indentStep;
  const title = (
    <Text
      numberOfLines={1}
      style={{
        flexShrink: 1,
        color: row.muted ? p.muted : p.foreground,
        fontSize: row.muted ? g.titleFontSize - 1 : g.titleFontSize,
        lineHeight: g.titleLine,
        fontWeight: active && settings.boldActiveTitle ? "600" : "400",
        opacity: active || row.hovered ? 1 : row.muted ? 1 : 0.85,
      }}
    >
      {row.label}
      {row.detail ? <Text style={{ fontSize: 11 }}> · {row.detail}</Text> : null}
    </Text>
  );
  const chip = row.chip ? (
    <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11 }}>
      {row.chip}
    </Text>
  ) : null;
  const layout = row.provider === undefined ? "single" : settings.rowLayout;
  const badge = row.badge && settings.worktreeBadgeMode !== "hidden" ? <WorktreeBadge mode={settings.worktreeBadgeMode} p={p} /> : null;
  const diff = row.diff ? (
    <Text
      numberOfLines={1}
      style={{ flexShrink: 0, fontSize: 11, lineHeight: layout === "two-line" ? SUB_LINE : g.titleLine, fontVariant: ["tabular-nums"] }}
    >
      <Text style={{ color: p.success }}>+{layout === "two-line" ? shortCount(row.diff.additions) : row.diff.additions}</Text>
      <Text style={{ color: p.danger }}> -{layout === "two-line" ? shortCount(row.diff.deletions) : row.diff.deletions}</Text>
    </Text>
  ) : null;
  const pins =
    row.topPin || row.levelPin ? (
      <View style={{ flexDirection: "row", gap: 2, transform: [{ translateY: 1 }] }}>
        {row.topPin ? <Icon name="Pin" size={11} color={p.accent} /> : null}
        {row.levelPin ? <Icon name="Pin" size={11} color={p.muted} /> : null}
      </View>
    ) : null;
  const marks = (
    <>
      {row.capsule ? <PreviewCapsule capsule={row.capsule} p={p} /> : null}
      {row.status ? <StatusMark bucket={row.status} p={p} /> : null}
    </>
  );
  const end = row.hovered ? <HoverButtons settings={settings} g={g} p={p} /> : marks;
  // Two lines: the branch as quiet text, no folder, as in the tree.
  const branchText =
    row.badge && settings.worktreeBadgeMode === "full" ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="FolderGit2" size={11} color={p.worktrees[0]} />
        <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11.5, lineHeight: SUB_LINE }}>
          feat/ui
        </Text>
      </View>
    ) : null;
  return (
    <View
      style={{
        minHeight: g.rowMinHeight,
        paddingVertical: g.rowPaddingY,
        paddingLeft: left,
        paddingRight: 10,
        marginBottom: g.rowGap,
        borderRadius: 7,
        flexDirection: "row",
        alignItems: layout === "two-line" ? "flex-start" : "center",
        gap: 7,
        borderWidth: showBorder ? 1 : 0,
        borderColor: showBorder ? sel.borderColor : "transparent",
        backgroundColor: active ? sel.backgroundColor : row.hovered ? p.hover : "transparent",
      }}
    >
      {active && sel.barColor ? (
        <View style={{ position: "absolute", left: 2, top: 4, bottom: 4, width: 3, borderRadius: 2, backgroundColor: sel.barColor }} />
      ) : null}
      {guides
        ? Array.from({ length: row.depth + 1 }, (_, column) => (
            <View
              key={column}
              style={{ position: "absolute", left: g.connectorX(column) - 0.5, top: -2, bottom: -2, width: 1, backgroundColor: p.guide }}
            />
          ))
        : null}
      {row.provider ? (
        <ProviderMark provider={row.provider} p={p} />
      ) : (
        <View style={{ width: 16, alignItems: "center" }}>
          <Icon name={row.icon ?? "Dot"} size={13} color={p.muted} />
        </View>
      )}
      {layout === "single" ? (
        <>
          {title}
          {row.badges?.map((b) => (
            <Text key={b.text} style={{ fontSize: 11, color: b.color, fontVariant: ["tabular-nums"] }}>
              {b.text}
            </Text>
          ))}
          {chip}
          <View style={{ flex: 1 }} />
          {badge}
          {diff}
          {row.hovered ? (
            <HoverButtons settings={settings} g={g} p={p} />
          ) : (
            <>
              {pins}
              {marks}
            </>
          )}
        </>
      ) : layout === "quiet" ? (
        // Minimal: title, pins and status; the rest waits in the card the tree opens on hover.
        <>
          {title}
          {row.hovered ? null : pins}
          <View style={{ flex: 1 }} />
          {end}
        </>
      ) : (
        <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            {title}
            {row.hovered ? null : pins}
            {settings.worktreeBadgeMode === "icon" ? badge : null}
            <View style={{ flex: 1 }} />
            {end}
          </View>
          {chip || diff || branchText ? (
            <SubLine
              left={
                <>
                  {chip}
                  {branchText}
                </>
              }
              right={diff}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

function WorktreeBadge({ mode, p }: { mode: SidebarSettings["worktreeBadgeMode"]; p: Palette }): ReactNode {
  if (mode === "hidden") return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name="FolderGit2" size={12} color={p.worktrees[0]} />
      {mode === "full" ? <Text style={{ color: p.worktrees[0], fontSize: 11 }}>feat/ui</Text> : null}
    </View>
  );
}

function HoverButtons({ settings, g, p }: { settings: SidebarSettings; g: SidebarGeometry; p: Palette }) {
  const ids = settings.hoverActions;
  if (ids.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", gap: 2 }}>
      {ids.map((id) => (
        <View key={id} style={{ width: 20, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
          <View style={{ transform: [{ translateY: id === "level-pin" ? 1 : 0 }] }}>
            <Icon name={HOVER_ICON[id]} size={13} color={p.muted} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** The tree's capsule (see `RowCapsule`), without its press. */
function PreviewCapsule({ capsule, p }: { capsule: Capsule; p: Palette }) {
  const needs = capsule.needs ?? 0;
  const busy = capsule.busy ?? 0;
  const tone = !capsule.open && needs > 0;
  const muted = tone ? p.warning : p.muted;
  const lead = needs > 0 ? { n: needs, color: p.warning } : busy > 0 ? { n: busy, color: p.running } : null;
  const num = { fontSize: 11, lineHeight: 14, fontVariant: ["tabular-nums" as const] };
  return (
    <View
      style={{
        height: 20,
        paddingLeft: 7,
        paddingRight: 5,
        borderRadius: 10,
        backgroundColor: tone ? p.warningTint : p.hover,
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
      }}
    >
      {lead ? (
        <>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: lead.color }} />
          <Text style={{ ...num, color: lead.color, fontWeight: "600" }}>{lead.n}</Text>
          <Text style={{ ...num, color: p.muted, opacity: 0.55 }}>/</Text>
        </>
      ) : null}
      <Text style={{ ...num, color: lead ? p.muted : muted, fontWeight: lead ? "500" : "600" }}>{capsule.total}</Text>
      <Icon name={capsule.open ? "ChevronDown" : "ChevronRight"} size={11} color={muted} />
    </View>
  );
}
