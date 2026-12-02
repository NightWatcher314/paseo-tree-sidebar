// The settings screen's live preview: a small made-up sidebar drawn with the same marks, capsule,
// pins and hover buttons as the tree, following every setting that changes how the tree looks.
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { computeGeometry, type SidebarGeometry, type SidebarSettings } from "../../shared/sidebar-settings";
import { selectionColors, type Bucket, type Palette } from "../look";
import { ProviderMark, StatusMark } from "../marks";
import { HOVER_ICON } from "../tree/row";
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
  readonly diff?: { readonly additions: number; readonly deletions: number };
}

export function LivePreview({ settings, p }: { settings: SidebarSettings; p: Palette }) {
  const { t } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const { t: tc } = useTranslation(chatText);
  const g = computeGeometry(settings);
  const folded = settings.defaultCollapseSubagents;

  const pinned: PreviewRow[] = settings.showPinnedSection
    ? [{ key: "pinned", depth: 0, label: t("previewPinned"), provider: "codex", topPin: true, chip: "api", status: "done" }]
    : [];
  const project: PreviewRow[] = [
    {
      key: "parent",
      depth: 0,
      label: t("previewParent"),
      provider: "claude",
      status: "running",
      diff: { additions: 142, deletions: 38 },
      capsule: { busy: 1, total: settings.showRunningItems ? 3 : 2, open: true },
    },
    { key: "active", depth: 1, label: t("previewActive"), provider: "claude", active: true, badge: true, levelPin: true, status: "done" },
    { key: "deep", depth: 2, label: t("previewDeep"), provider: "codex", status: "running" },
    ...(settings.showRunningItems
      ? [{ key: "shell", depth: 2, label: "npm test", icon: "SquareTerminal", muted: true, detail: "2m" } satisfies PreviewRow]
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
    // Empty workspaces always fold here; quiet sessions too when the setting covers every project.
    { key: "inactive", depth: 0, label: ts("inactiveGroup", { n: settings.olderSessions === "all" ? 4 : 1 }), icon: "ChevronRight", muted: true },
  ];
  const general: PreviewRow[] = [
    { key: "chat", depth: 0, label: t("previewChat"), provider: "claude", status: "done" },
    ...(settings.olderSessions !== "off"
      ? [{ key: "chat-older", depth: 0, label: ts("inactiveGroup", { n: 6 }), icon: "ChevronRight", muted: true } satisfies PreviewRow]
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
      <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600", marginBottom: 6 }}>{t("previewHeading")}</Text>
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
  const twoLine = settings.rowLayout === "two-line" && row.provider !== undefined;
  const showBorder = active && sel.borderColor !== "transparent";
  // Pinned rows sit one step left, as in the tree: no project rail above them.
  const left = guides ? g.slotX(row.depth) : g.slotX(row.depth) - g.indentStep;
  const diffMark = row.diff ? (
    <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: g.titleLine, fontVariant: ["tabular-nums"] }}>
      <Text style={{ color: p.success }}>+{row.diff.additions}</Text>
      <Text style={{ color: p.danger }}> -{row.diff.deletions}</Text>
    </Text>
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
        alignItems: twoLine ? "flex-start" : "center",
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
      {twoLine ? (
        <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
          <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0 }}>
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                minWidth: 0,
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
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: g.titleLine }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden" }}>
              {row.chip ? (
                <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11 }}>
                  {row.chip}
                </Text>
              ) : null}
              {row.badge ? <WorktreeBadge mode={settings.worktreeBadgeMode} p={p} /> : null}
              {diffMark}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
              {row.hovered ? (
                <HoverButtons settings={settings} g={g} p={p} />
              ) : (
                <>
                  {row.topPin || row.levelPin ? (
                    <View style={{ flexDirection: "row", gap: 2, transform: [{ translateY: 1 }] }}>
                      {row.topPin ? <Icon name="Pin" size={11} color={p.accent} /> : null}
                      {row.levelPin ? <Icon name="Pin" size={11} color={p.muted} /> : null}
                    </View>
                  ) : null}
                  {row.capsule ? <PreviewCapsule capsule={row.capsule} p={p} /> : null}
                  {row.status ? <StatusMark bucket={row.status} p={p} /> : null}
                </>
              )}
            </View>
          </View>
        </View>
      ) : (
        <>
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
          {row.chip ? (
            <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11 }}>
              {row.chip}
            </Text>
          ) : null}
          <View style={{ flex: 1 }} />
          {row.badge ? <WorktreeBadge mode={settings.worktreeBadgeMode} p={p} /> : null}
          {diffMark}
          {row.hovered ? (
            <HoverButtons settings={settings} g={g} p={p} />
          ) : (
            <>
              {row.topPin || row.levelPin ? (
                <View style={{ flexDirection: "row", gap: 2, transform: [{ translateY: 1 }] }}>
                  {row.topPin ? <Icon name="Pin" size={11} color={p.accent} /> : null}
                  {row.levelPin ? <Icon name="Pin" size={11} color={p.muted} /> : null}
                </View>
              ) : null}
              {row.capsule ? <PreviewCapsule capsule={row.capsule} p={p} /> : null}
              {row.status ? <StatusMark bucket={row.status} p={p} /> : null}
            </>
          )}
        </>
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
