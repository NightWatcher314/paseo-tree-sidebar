// The settings screen's live preview: a small made-up sidebar drawn with the same marks, capsule,
// pins and hover buttons as the tree, following every setting that changes how the tree looks.
import { useState, type ComponentProps } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  computeGeometry,
  effectiveOlderScope,
  PINNED_GUTTER,
  pinnedGeometry,
  type SidebarGeometry,
  type SidebarSettings,
} from "../../shared/sidebar-settings";
import { selectionColors, type Bucket, type Palette } from "../look";
import { ProviderMark } from "../marks";
import { headingIconSize, HostHeader, SectionHeading } from "../tree/section-heading";
import { HOVER_ICON, SessionCapsule, renderConnectors, RowOutline, rowFrameStyle, SOLID_PIN_SVG, staticElbowPin, titleStyle } from "../tree/row";
import { entryTrails, type EntryTrail } from "../../shared/running-items";
import { renderSessionContent, TerminalCount } from "../tree/session-content";
import { chatText } from "../chat-strings";
import { workspaceTabText } from "./workspace-tab-strings";
import { sidebarText } from "../sidebar-strings";
import { extText } from "./ext-strings";
import { searchBarVisualStyle } from "./sidebar-header";

const PREVIEW_WORKTREE = {
  info: {
    kind: "git", worktreePath: "/repo/ui", mainWorktreePath: "/repo", isMain: false,
    branch: "feat/ui", defaultBranch: "main", head: null, detached: false,
  },
  spec: { tone: "linked", label: "feat/ui", folder: "ui", detached: false },
} as const;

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
  readonly capsule?: Pick<ComponentProps<typeof SessionCapsule>, "summary" | "running" | "open">;
  readonly badge?: boolean;
  readonly levelPin?: boolean;
  readonly topPin?: boolean;
  readonly chip?: string;
  readonly terminals?: readonly { key: string; icon: string }[];
  readonly detail?: string;
  readonly badges?: readonly { readonly text: string; readonly color: string }[];
  readonly diff?: { readonly additions: number; readonly deletions: number };
}

const PREVIEW_RUNNING: readonly PreviewRow[] = [
  { key: "shell", depth: 2, label: "npm test", icon: "SquareTerminal", muted: true, status: "running", detail: "2m" },
  { key: "watch", depth: 2, label: "tsc --watch", icon: "SquareTerminal", muted: true, status: "running", detail: "5m" },
  { key: "subagent", depth: 2, label: "Explore codebase", icon: "Bot", muted: true, status: "running", detail: "18s" },
];

const PREVIEW_TERMINALS = [
  { key: "ws-script", icon: "Play" },
  { key: "ws-term", icon: "SquareTerminal" },
] as const;

const PREVIEW_TOTAL_SESSIONS = 10;
const PREVIEW_CLOSED = 3;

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
  const { t: tabs } = useTranslation(workspaceTabText);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const open = !collapsible || expanded;
  const [hostOpen, setHostOpen] = useState(true);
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

  const closedRows: PreviewRow[] = [];
  if (settings.groupClosedSessions) {
    closedRows.push({ key: "closed", depth: 1, label: t("closedGroup", { n: PREVIEW_CLOSED }), icon: "ChevronRight", muted: true });
  } else {
    // The active child is level-pinned and doesn't consume a slot. Keep a lone overflow row visible.
    const limit = settings.maxVisibleSessions;
    const shown = limit > 0 && PREVIEW_CLOSED > limit + 1 ? limit : PREVIEW_CLOSED;
    for (let n = 1; n <= shown; n++) {
      closedRows.push({ key: `closed-${n}`, depth: 1, label: t("previewClosedSession", { n }), provider: "codex", status: "done" });
    }
    if (shown < PREVIEW_CLOSED) {
      closedRows.push({ key: "closed-more", depth: 1, label: t("sessionsMore", { n: PREVIEW_CLOSED - shown }), icon: "Ellipsis", muted: true });
    }
  }
  const pinned: PreviewRow[] = settings.showPinnedSection
    ? [{ key: "pinned", depth: 0, label: t("previewPinned"), provider: "codex", chip: t("previewProject"), status: "done" }]
    : [];
  const project: PreviewRow[] = [
    ...(!settings.showPinnedSection
      ? [{ key: "pinned-in-project", depth: 0, label: t("previewPinned"), provider: "codex", topPin: true, status: "done" } satisfies PreviewRow]
      : []),
    {
      key: "parent",
      depth: 0,
      label: t("previewParent"),
      provider: "claude",
      status: "waiting",
      terminals: settings.terminalDisplay === "chip" ? PREVIEW_TERMINALS : undefined,
      diff: { additions: 142, deletions: 38 },
      capsule: {
        summary: { totalCount: 2 + PREVIEW_CLOSED, runningCount: 1 },
        running: { count: settings.terminalDisplay === "rows" ? PREVIEW_TERMINALS.length : 0 },
        open: true,
      },
    },
    {
      key: "active", depth: 1, label: t("previewActive"), provider: "claude", active: true, badge: true, levelPin: true, status: "done",
      capsule: {
        summary: { totalCount: 1, runningCount: 1 },
        running: settings.showRunningItems ? { count: PREVIEW_RUNNING.length, active: PREVIEW_RUNNING.length } : null,
        open: true,
      },
    },
    { key: "deep", depth: 2, label: t("previewDeep"), provider: "codex", status: "running" },
    ...visibleRunning,
    ...(hiddenRunning > 0
      ? [{ key: "running-more", depth: 2, label: t("runningMore", { n: hiddenRunning }), icon: "Ellipsis", muted: true } satisfies PreviewRow]
      : []),
    ...(settings.terminalDisplay !== "rows" ? [] : settings.showOpenPanels
      ? [{ key: "panels", depth: 1, label: tabs("panels", { n: PREVIEW_TERMINALS.length }), icon: "ChevronRight", muted: true }]
      : PREVIEW_TERMINALS.map(item => ({ ...item, depth: 1, muted: true,
          label: t(item.icon === "Play" ? "terminalKindScript" : "terminalKindTerminal") }))),
    ...closedRows,
    { key: "hover", depth: 0, label: t("previewHover"), provider: "codex", hovered: true, status: "done" },
    {
      key: "folded",
      depth: 0,
      label: t("previewFolded"),
      provider: "claude",
      status: "done",
      capsule: { summary: { totalCount: 2, needsCount: 1 }, open: !folded },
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

  function rows(items: PreviewRow[]) {
    const trails = entryTrails(items, false);
    return items.map((row, i) => (
      <PreviewRowView key={row.key} row={row} settings={settings} g={g} p={p} trail={trails[i]} />
    ));
  }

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
          <SearchBarPreview settings={settings} g={g} p={p} placeholder={t(settings.showSearchBar ? "searchPlaceholder" : "toolbarTitle")} />
          {pinned.length > 0 ? (
            <View style={{ paddingBottom: 6, marginBottom: Math.max(4, g.projectBlockGap - 2), borderBottomWidth: 1, borderBottomColor: p.guide }}>
              <View style={{ marginLeft: -PINNED_GUTTER }}>
                {pinned.map((row) => (
                  <PreviewRowView key={row.key} row={row} settings={settings} g={pinnedGeometry(g)} p={p} />
                ))}
              </View>
            </View>
          ) : null}
          {settings.showHostHeaders ? (
            <HostHeader
              hostId="preview" label={t("previewHost")} icon="Laptop" online first open={hostOpen}
              activity={hostOpen ? undefined : [{ bucket: "needs_input", count: 1 }]}
              onToggle={() => setHostOpen((v) => !v)} g={g} p={p} compact={collapsible}
            />
          ) : null}
          {!settings.showHostHeaders || hostOpen ? (
            <>
              <ProjectHeader label={t("previewProject")} showIcon={settings.showProjectIcons} g={g} p={p} />
              {rows(project)}
              {settings.showGeneral ? (
                <>
                  <View style={{ height: g.projectBlockGap }} />
                  <ProjectHeader label={tc("title")} g={g} p={p} />
                  {rows(general)}
                </>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function ProjectHeader({ label, showIcon = false, g, p }: { label: string; showIcon?: boolean; g: SidebarGeometry; p: Palette }) {
  const iconSize = headingIconSize(g);
  const initial = label.trim().charAt(0).toUpperCase() || "P";
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: g.x0 - 8,
        paddingRight: 8,
        minHeight: g.rowMinHeight,
        marginBottom: g.projectGapBelow,
      }}
    >
      <SectionHeading label={label} open g={g} p={p} color={p.muted} icon={showIcon ? (
        <View style={{
          width: iconSize, height: iconSize, borderRadius: 4, backgroundColor: p.accentTintStrong,
          alignItems: "center", justifyContent: "center",
        }}>
          <Text style={{ color: p.accent, fontSize: Math.max(9, iconSize - 6), fontWeight: "700" }}>{initial}</Text>
        </View>
      ) : null} />
      <View style={{ flex: 1 }} />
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
      {settings.showSearchBar ? <Icon name="Search" size={13} color={p.muted} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, fontSize: g.titleFontSize - 0.5, color: p.muted, opacity: 0.65 }}>
        {placeholder}
      </Text>
      <View style={{ width: 1, height: 12, backgroundColor: p.guide }} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
        {!settings.showSearchBar ? <Icon name="Search" size={13} color={p.muted} /> : null}
        <Icon name="ListFilter" size={13} color={p.muted} />
        <Icon name="SlidersHorizontal" size={13} color={p.muted} />
      </View>
    </View>
  );
}

function PreviewRowView({
  row,
  settings,
  g,
  p,
  trail,
}: {
  row: PreviewRow;
  settings: SidebarSettings;
  g: SidebarGeometry;
  p: Palette;
  trail?: EntryTrail;
}) {
  const sel = selectionColors(p, settings.selectionStyle);
  const active = row.active === true;
  const showBorder = active && sel.borderColor !== "transparent";
  const isPinned = Boolean(row.topPin || row.levelPin);
  const showHoverPin = Boolean(row.hovered && !isPinned && settings.hoverActions.includes("level-pin"));
  const trailing = row.depth > 0 && (row.levelPin || showHoverPin);
  const showElbowPin = !trailing && (isPinned || showHoverPin);
  const subFont = g.subFontSize ?? 11;
  const title = (
    <>
      <Text
        numberOfLines={1}
        style={{
          ...titleStyle({ settings, g, p }, active || !!row.hovered, active),
          ...(row.muted ? { color: p.muted, fontSize: g.titleFontSize - 1, opacity: 1 } : null),
        }}
      >
        {row.label}
        {row.detail ? <Text style={{ fontSize: subFont }}> · {row.detail}</Text> : null}
      </Text>
      {row.badges?.map((b) => (
        <Text key={b.text} style={{ fontSize: subFont, color: b.color, fontVariant: ["tabular-nums"] }}>
          {b.text}
        </Text>
      ))}
    </>
  );
  const chip = row.chip ? (
    <Text numberOfLines={1} style={{ color: p.muted, fontSize: subFont }}>
      {row.chip}
    </Text>
  ) : null;
  const layout = row.provider === undefined ? "single" : settings.rowLayout;
  const terminalChips = row.terminals?.map(({ key, icon }) => (
    <TerminalCount key={key} icon={icon} count={1} height={layout === "two-line" ? g.subLine : g.titleLine} g={g} p={p} />
  ));
  return (
    <View
      style={{
        ...rowFrameStyle(g, row.depth),
        backgroundColor: active ? sel.backgroundColor : row.hovered ? p.hover : "transparent",
      }}
    >
      {showBorder ? <RowOutline color={sel.borderColor} /> : null}
      {active && sel.barColor ? (
        <View style={{ position: "absolute", left: 2, top: 4, bottom: 4, width: 3, borderRadius: 2, backgroundColor: sel.barColor }} />
      ) : null}
      {trail ? renderConnectors(trail, g, p.guide, showElbowPin) : null}
      {showElbowPin ? staticElbowPin(row.depth, { global: !!row.topPin, level: !!row.levelPin }, g, p) : null}
      {row.provider ? (
        <ProviderMark provider={row.provider} p={p} />
      ) : (
        <View style={{ width: 16, alignItems: "center" }}>
          <Icon name={row.icon ?? "Dot"} size={13} color={p.muted} />
        </View>
      )}
      {renderSessionContent({
        layout, g, p, title,
        time: settings.showSessionTime && row.provider ? (row.key.startsWith("pinned") ? "12/08" : row.depth ? "09:16" : "14:32") : null,
        status: row.status,
        actions: row.hovered ? <HoverButtons settings={settings} g={g} p={p} /> : null,
        pinButton: trailing ? (
          <View style={{ width: 18, alignItems: "center" }}>
            {row.levelPin ? <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
              : <Icon name="Pin" size={13} color={p.muted} />}
          </View>
        ) : null,
        capsule: row.capsule ? <SessionCapsule {...row.capsule} fontSize={subFont} p={p} /> : null,
        project: chip,
        worktree: row.badge && settings.worktreeBadgeMode !== "hidden"
          ? { ...PREVIEW_WORKTREE, iconOnly: settings.worktreeBadgeMode === "icon" }
          : null,
        terminals: terminalChips,
        diff: row.diff,
      })}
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
