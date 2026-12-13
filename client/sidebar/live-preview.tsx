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
import { ProviderMark, StatusMark, StatusRing } from "../marks";
import { ELBOW_PIN_HALF, ELBOW_PIN_HEIGHT, HOVER_ICON, SOLID_PIN_SVG, SUB_LINE, SubLine } from "../tree/row";
import { shortCount } from "../../shared/sidebar-logic";
import { chatText } from "../chat-strings";
import { sidebarText } from "../sidebar-strings";
import { extText } from "./ext-strings";
import { searchBarVisualStyle } from "./sidebar-header";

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
  readonly terminalCount?: number;
  readonly detail?: string;
  readonly badges?: readonly { readonly text: string; readonly color: string }[];
  readonly diff?: { readonly additions: number; readonly deletions: number };
}

const PREVIEW_RUNNING: readonly PreviewRow[] = [
  { key: "shell", depth: 2, label: "npm test", icon: "SquareTerminal", muted: true, status: "running", detail: "2m" },
  { key: "watch", depth: 2, label: "tsc --watch", icon: "SquareTerminal", muted: true, status: "running", detail: "5m" },
  { key: "subagent", depth: 2, label: "Explore codebase", icon: "Bot", muted: true, status: "running", detail: "18s" },
];

const PREVIEW_TERMINALS: readonly PreviewRow[] = [
  { key: "ws-script", depth: 1, label: "dev", icon: "Play", muted: true },
  { key: "ws-term", depth: 1, label: "zsh", icon: "SquareTerminal", muted: true },
];

const PREVIEW_TOTAL_SESSIONS = 10;

export function LivePreview({
  settings,
  p,
  hostBaseFontSize,
  collapsible = false,
  defaultExpanded = true,
}: {
  settings: SidebarSettings;
  p: Palette;
  hostBaseFontSize?: number;
  collapsible?: boolean;
  defaultExpanded?: boolean;
}) {
  const { t } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const { t: tc } = useTranslation(chatText);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const open = !collapsible || expanded;
  const g = computeGeometry({ ...settings, hostBaseFontSize });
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
      status: "waiting",
      terminalCount: settings.terminalDisplay === "chip" ? PREVIEW_TERMINALS.length : undefined,
      diff: { additions: 142, deletions: 38 },
      capsule: {
        busy: 1,
        total:
          2 +
          (settings.showRunningItems ? PREVIEW_RUNNING.length : 0) +
          (settings.terminalDisplay === "rows" ? PREVIEW_TERMINALS.length : 0),
        open: true,
      },
    },
    ...(settings.terminalDisplay === "rows" ? PREVIEW_TERMINALS : []),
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
      status: "done",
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
          {settings.showSearchBar ? (
            <SearchBarPreview settings={settings} g={g} p={p} placeholder={t("searchPlaceholder")} />
          ) : null}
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
              <Text style={{ color: p.muted, fontSize: g.subFontSize ?? 11, fontWeight: "600", letterSpacing: 0.4 }}>{t("previewHost")}</Text>
            </View>
          ) : null}
          <ProjectHeader label={t("previewProject")} showIcon={settings.showProjectIcons} g={g} p={p} />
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

function ProjectHeader({ label, showIcon = false, g, p }: { label: string; showIcon?: boolean; g: SidebarGeometry; p: Palette }) {
  const iconSize = Math.max(14, Math.min(20, g.titleFontSize + 2));
  const initial = label.trim().charAt(0).toUpperCase() || "P";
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
      {showIcon ? (
        <View
          style={{
            width: iconSize,
            height: iconSize,
            borderRadius: 4,
            backgroundColor: p.accentTintStrong,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Text style={{ color: p.accent, fontSize: Math.max(9, iconSize - 6), fontWeight: "700" }}>{initial}</Text>
        </View>
      ) : null}
      <Text numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: g.titleFontSize, fontWeight: "600" }}>
        {label}
      </Text>
      <Icon name="Plus" size={14} color={p.muted} />
    </View>
  );
}

function SearchBarPreview({
  settings,
  g,
  p,
  placeholder,
}: {
  settings: SidebarSettings;
  g: SidebarGeometry;
  p: Palette;
  placeholder: string;
}) {
  const visual = searchBarVisualStyle({
    shape: settings.searchBarShape,
    surface: settings.searchBarSurface,
    p,
  });
  return (
    <View
      style={[
        {
          height: Math.max(30, Math.min(34, g.rowMinHeight)),
          marginBottom: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
        },
        visual.capsule,
      ]}
    >
      <Icon name="Search" size={13} color={p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, fontSize: g.titleFontSize - 0.5, color: p.muted, opacity: 0.65 }}>
        {placeholder}
      </Text>
      <View style={{ width: 1, height: 12, backgroundColor: p.guide }} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
        <Icon name="ListFilter" size={13} color={p.muted} />
        <Icon name="ArrowUpDown" size={13} color={p.muted} />
      </View>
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
  // Pinned rows share the same leading slot as depth-0 project rows so their left elbow pin
  // (`x = x0`) and provider mark align vertically with projects below.
  const left = g.slotX(row.depth);
  const own = g.clampedDepth(row.depth);
  const isPinned = Boolean(row.topPin || row.levelPin);
  const showHoverPin = Boolean(row.hovered && !isPinned && settings.hoverActions.includes("level-pin"));
  const showElbowPin = isPinned || showHoverPin;
  const pinTop = Math.round(g.elbowY - ELBOW_PIN_HALF);
  const pinBottom = pinTop + ELBOW_PIN_HEIGHT;
  const subFont = g.subFontSize ?? 11;
  const subHeight = g.subLine ?? SUB_LINE;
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
      {row.detail ? <Text style={{ fontSize: subFont }}> · {row.detail}</Text> : null}
    </Text>
  );
  const chip = row.chip ? (
    <Text numberOfLines={1} style={{ color: p.muted, fontSize: subFont }}>
      {row.chip}
    </Text>
  ) : null;
  const layout = row.provider === undefined ? "single" : settings.rowLayout;
  const badge = row.badge && settings.worktreeBadgeMode !== "hidden" ? <WorktreeBadge mode={settings.worktreeBadgeMode} fontSize={subFont} p={p} /> : null;
  const diff = row.diff ? (
    <Text
      numberOfLines={1}
      style={{ flexShrink: 0, fontSize: subFont, lineHeight: layout === "two-line" ? subHeight : g.titleLine, fontVariant: ["tabular-nums"] }}
    >
      <Text style={{ color: p.success }}>+{layout === "two-line" ? shortCount(row.diff.additions) : row.diff.additions}</Text>
      <Text style={{ color: p.danger }}> -{layout === "two-line" ? shortCount(row.diff.deletions) : row.diff.deletions}</Text>
    </Text>
  ) : null;
  const terminalChip =
    row.terminalCount && row.terminalCount > 0 ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, height: layout === "two-line" ? subHeight : g.titleLine }}>
        <Icon name="SquareTerminal" size={11} color={p.muted} />
        <Text style={{ fontSize: subFont, color: p.muted, fontVariant: ["tabular-nums"] }}>{row.terminalCount}</Text>
      </View>
    ) : null;
  const marks = (
    <>
      {row.status ? <StatusMark bucket={row.status} p={p} /> : null}
      {row.capsule ? <PreviewCapsule capsule={row.capsule} fontSize={subFont} p={p} /> : null}
    </>
  );
  const end = row.hovered ? <HoverButtons settings={settings} g={g} p={p} /> : marks;
  // Two lines: the branch as quiet text, no folder, as in the tree.
  const branchText =
    row.badge && settings.worktreeBadgeMode === "full" ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="FolderGit2" size={11} color={p.worktrees[0]} />
        <Text numberOfLines={1} style={{ color: p.muted, fontSize: subFont + 0.5, lineHeight: subHeight }}>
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
        ? Array.from({ length: own + 1 }, (_, column) => {
            const x = g.connectorX(column) - 0.5;
            if (column === own && showElbowPin) {
              return (
                <View key={column} pointerEvents="none" style={{ position: "absolute", left: x, top: -2, bottom: -2, width: 1 }}>
                  {pinTop > -2 ? (
                    <View style={{ position: "absolute", left: 0, top: 0, height: pinTop + 2, width: 1, backgroundColor: p.guide }} />
                  ) : null}
                  <View style={{ position: "absolute", left: 0, top: pinBottom + 2, bottom: 0, width: 1, backgroundColor: p.guide }} />
                </View>
              );
            }
            return (
              <View
                key={column}
                style={{ position: "absolute", left: x, top: -2, bottom: -2, width: 1, backgroundColor: p.guide }}
              />
            );
          })
        : null}
      {showElbowPin ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: g.connectorX(own) - 8,
            top: pinTop,
            width: 16,
            height: ELBOW_PIN_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
            zIndex: 2,
          }}
        >
          <View
            style={{
              opacity: row.topPin ? 1 : row.levelPin ? 0.68 : 0.78,
              transform: [{ translateY: 1 }],
            }}
          >
            {isPinned ? (
              <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={row.topPin ? p.accent : p.foreground} />
            ) : (
              <Icon name="Pin" size={12} color={p.muted} />
            )}
          </View>
        </View>
      ) : null}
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
            <Text key={b.text} style={{ fontSize: subFont, color: b.color, fontVariant: ["tabular-nums"] }}>
              {b.text}
            </Text>
          ))}
          {chip}
          <View style={{ flex: 1 }} />
          {badge}
          {terminalChip}
          {diff}
          {row.hovered ? <HoverButtons settings={settings} g={g} p={p} /> : marks}
        </>
      ) : layout === "quiet" ? (
        // Minimal: title and status; the rest waits in the card the tree opens on hover.
        <>
          {title}
          <View style={{ flex: 1 }} />
          {end}
        </>
      ) : (
        <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            {title}
            {settings.worktreeBadgeMode === "icon" ? badge : null}
            <View style={{ flex: 1 }} />
            {end}
          </View>
          {chip || terminalChip || diff || branchText ? (
            <SubLine
              height={subHeight}
              left={
                <>
                  {chip}
                  {branchText}
                </>
              }
              right={
                <>
                  {terminalChip}
                  {diff}
                </>
              }
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

function WorktreeBadge({ mode, fontSize, p }: { mode: SidebarSettings["worktreeBadgeMode"]; fontSize: number; p: Palette }): ReactNode {
  if (mode === "hidden") return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name="FolderGit2" size={12} color={p.worktrees[0]} />
      {mode === "full" ? <Text style={{ color: p.worktrees[0], fontSize }}>feat/ui</Text> : null}
    </View>
  );
}

function HoverButtons({ settings, g, p }: { settings: SidebarSettings; g: SidebarGeometry; p: Palette }) {
  const ids = settings.hoverActions.filter((id) => id !== "level-pin");
  if (ids.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", gap: 2 }}>
      {ids.map((id) => (
        <View key={id} style={{ width: 20, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
          <Icon name={HOVER_ICON[id]} size={13} color={p.muted} />
        </View>
      ))}
    </View>
  );
}

/** The tree's capsule (see `RowCapsule`), without its press. */
function PreviewCapsule({ capsule, fontSize, p }: { capsule: Capsule; fontSize: number; p: Palette }) {
  const needs = capsule.needs ?? 0;
  const busy = capsule.busy ?? 0;
  const tone = !capsule.open && needs > 0;
  const muted = tone ? p.warning : p.muted;
  const lead = needs > 0 ? { n: needs, color: p.warning } : busy > 0 ? { n: busy, color: p.running } : null;
  const num = { fontSize, lineHeight: fontSize + 3, fontVariant: ["tabular-nums" as const] };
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
          {needs > 0 ? (
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: lead.color }} />
          ) : (
            <StatusRing color={lead.color} hollow />
          )}
          <Text style={{ ...num, color: lead.color, fontWeight: "600" }}>{lead.n}</Text>
          <Text style={{ ...num, color: p.muted, opacity: 0.55 }}>/</Text>
        </>
      ) : null}
      <Text style={{ ...num, color: lead ? p.muted : muted, fontWeight: lead ? "500" : "600" }}>{capsule.total}</Text>
      <Icon name={capsule.open ? "ChevronDown" : "ChevronRight"} size={11} color={muted} />
    </View>
  );
}
