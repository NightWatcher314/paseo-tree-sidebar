import { useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { FilterStatusBucket, SidebarFilter } from "../../shared/sidebar-logic";
import type { HostIcon } from "../../shared/sidebar-settings";
import { withAlpha, type Palette } from "../look";
import { HostMark, ProviderMark, StatusGlyph } from "../marks";
import { HOST_FONT_FAMILY } from "../web";
import { extText } from "./ext-strings";
import { filterGridText } from "./filter-grid-strings";

const STATUS_ORDER = ["needs_input", "failed", "running", "waiting", "attention"] as const;

export interface SidebarHostOption {
  readonly id: string;
  readonly label: string;
  readonly icon?: HostIcon;
}

interface FilterGridProps {
  p: Palette;
  compact: boolean;
  filter: SidebarFilter;
  hosts: readonly SidebarHostOption[];
  availableProviders: readonly string[];
  counts: Readonly<Record<FilterStatusBucket, number>>;
  pinned: boolean;
  onTogglePin(): void;
  onToggleStatus(bucket: FilterStatusBucket): void;
  onToggleHost(id: string): void;
  onToggleProvider(id: string): void;
}

interface Choice {
  kind: "status" | "host" | "provider";
  id: string;
  label: string;
  selected: boolean;
  glyph: ReactNode;
  row: number;
  col: number;
  count?: number;
  onPress(): void;
}

type GridKey = { key: string; target: View; preventDefault(): void; stopPropagation(): void };

// A row may have only a host, only a status or a partial final row of providers.
function moveFocus(event: GridKey, rows: View[][]) {
  const { key, target } = event;
  if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowRight") return;
  const y = rows.findIndex((row) => row.includes(target));
  if (y < 0) return; // The pin is outside the options.
  const x = rows[y].indexOf(target);
  const vertical = key === "ArrowUp" || key === "ArrowDown";
  const delta = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  const row = vertical ? rows[(y + delta + rows.length) % rows.length] : rows[y];
  const next = vertical ? Math.min(x, row.length - 1) : (x + delta + row.length) % row.length;
  event.preventDefault();
  event.stopPropagation();
  (row[next] ?? row[1]).focus(); // Only the right-hand column may extend past the status list.
}

// React Native Web drops title and some ARIA attributes from Pressable.
function webButton(node: View, selected: boolean, title: string, description?: string) {
  const element = node as unknown as { setAttribute(name: string, value: string): void };
  element.setAttribute("title", title);
  element.setAttribute("aria-pressed", String(selected));
  if (description) element.setAttribute("aria-description", description);
}

export function FilterGrid({
  p, compact, filter, hosts, availableProviders, counts, pinned,
  onTogglePin, onToggleStatus, onToggleHost, onToggleProvider,
}: FilterGridProps) {
  const { t } = useTranslation(extText);
  const { t: grid } = useTranslation(filterGridText);
  const [size, setSize] = useState<"small" | "narrow" | "wide">("narrow");
  const narrow = size !== "wide";
  const padding = narrow ? 7 : 9;
  const web = Platform.OS === "web";
  const labels = {
    needs_input: grid("needsInput"), failed: t("filterStatusFailed"), running: t("filterStatusRunning"),
    waiting: grid("waiting"), attention: t("filterStatusUnread"),
  };
  const pinLabel = grid(pinned ? "unpin" : "pin");
  const topRows = Math.max(STATUS_ORDER.length, hosts.length);
  const columns = Math.min(size === "small" ? 2 : 3, availableProviders.length);
  const providerRows = columns ? Math.ceil(availableProviders.length / columns) : 0;
  const rows = web ? Array.from({ length: topRows + providerRows }, () => [] as View[]) : null;

  function heading(label: string, pin = false, provider = false) {
    const height = provider ? (compact ? 25 : 23) : (compact ? 32 : 27);
    return (
      <View style={{
        flexDirection: "row", alignItems: "center", justifyContent: "space-between",
        height, paddingLeft: padding,
      }}>
        <Text numberOfLines={1} style={{ color: p.muted, fontSize: 12, fontWeight: "500", flexShrink: 1 }}>{label}</Text>
        {pin && <Pressable testID="sidebar-filter-pin" accessibilityRole="button" accessibilityLabel={pinLabel}
          accessibilityState={web ? undefined : { selected: pinned }}
          ref={web ? (node) => { if (node) webButton(node, pinned, pinLabel); } : undefined}
          onPress={onTogglePin} hitSlop={compact ? 4 : 0}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
            width: compact ? 36 : 29, height: compact ? 32 : 27, borderRadius: 6,
            alignItems: "center", justifyContent: "center",
            backgroundColor: pressed ? p.pressed : !compact && hovered ? p.hover : "transparent",
          })}>
          <View style={{ transform: [{ rotate: "28deg" }] }}>
            <Icon name="Pin" size={14} color={pinned ? p.accentText : p.muted} />
          </View>
        </Pressable>}
      </View>
    );
  }

  function choice({ kind, id, label, selected, glyph, onPress, row, col, count }: Choice) {
    const provider = kind === "provider";
    const countLabel = count === undefined ? undefined : t("filterMatches", { n: count });
    const color = selected ? p.accentText : p.foreground;
    const background = selected ? p.accentTint : "transparent";
    const hover = selected ? p.accentTintStrong : p.hover;
    const fontSize = narrow ? (provider ? 12 : 12.75) : (compact ? 14 : 13);
    const spacing = provider
      ? { gap: narrow ? 4 : 6, paddingLeft: narrow ? 2 : 4, paddingRight: narrow ? 13 : 18 }
      : { gap: narrow ? 6 : 8, paddingHorizontal: padding };
    return (
      <Pressable key={id} testID={`sidebar-filter-${kind}-${id}`} accessibilityRole="button"
        accessibilityLabel={web || !countLabel ? label : `${label}, ${countLabel}`}
        accessibilityState={web ? undefined : { selected }}
        ref={rows ? (node) => {
          if (!node) return;
          rows[row][col] = node;
          webButton(node, selected, countLabel ? grid("countHint") : label, countLabel);
        } : undefined}
        onPress={onPress}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
          flexDirection: "row", alignItems: "center", minWidth: 0, borderRadius: 7,
          flex: provider ? 1 : undefined, justifyContent: provider ? "center" : "flex-start",
          minHeight: compact ? 44 : 34, ...spacing,
          backgroundColor: pressed ? p.pressed : !compact && hovered ? hover : background,
        })}>
        <View aria-hidden style={{ width: narrow ? 15 : 16, alignItems: "center" }}>{glyph}</View>
        <Text numberOfLines={kind === "status" ? 2 : 1} ellipsizeMode="tail" style={{
          minWidth: 0, flexShrink: 1, color, fontFamily: kind === "host" ? HOST_FONT_FAMILY : undefined,
          fontWeight: selected || kind === "host" ? "500" : "400", fontSize,
        }}>{label}</Text>
        {(selected || kind === "host") && <View aria-hidden style={provider
          ? { position: "absolute", right: narrow ? 2 : 5 }
          : { width: 13, marginLeft: kind === "host" ? "auto" : 0 }}>
          {selected && <Icon name="Check" size={provider && narrow ? 11 : 13} color={p.accentText} />}
        </View>}
        {count !== undefined && <Text numberOfLines={1} style={{
          marginLeft: "auto", fontVariant: ["tabular-nums"], fontSize: compact && !narrow ? 13 : 12,
          color: selected ? p.accentText : p.muted,
        }}>{count}</Text>}
      </Pressable>
    );
  }

  const column = { flex: 1, minWidth: 0, gap: 1 };
  return (
    <View testID="sidebar-filter-grid" role="group" accessibilityLabel={t("filterTitle")}
      onLayout={({ nativeEvent: { layout: { width } } }) => setSize(width < 276 ? "small" : width < 350 ? "narrow" : "wide")}
      {...rows && { onKeyDown: (event: GridKey) => moveFocus(event, rows) }}
      style={{
        backgroundColor: p.background, borderColor: p.guide, borderWidth: 1,
        gap: 6, borderRadius: 11, minWidth: 0, padding: narrow ? 5 : 6,
      }}>
      <View style={{ flexDirection: "row", gap: narrow ? 4 : 7 }}>
        <View role="group" accessibilityLabel={t("filterStatusGroup")} style={column}>
          {heading(t("filterStatusGroup"), !hosts.length)}
          {STATUS_ORDER.map((bucket, row) => choice({
            kind: "status", id: bucket, label: labels[bucket], row, col: 0, count: counts[bucket],
            selected: filter.statuses.includes(bucket), onPress: () => onToggleStatus(bucket),
            glyph: bucket === "running" ? <View style={{
              width: 12, height: 12, borderRadius: 6, borderWidth: 1.7, borderColor: withAlpha(p.running, 0.32),
              borderTopColor: p.running, borderRightColor: p.running, transform: [{ rotate: "-17deg" }],
            }} /> : <StatusGlyph bucket={bucket} p={p} />,
          }))}
        </View>
        {hosts.length > 0 && <>
          <View style={{ width: 1, backgroundColor: p.guide }} />
          <View role="group" accessibilityLabel={t("filterHostGroup")} style={column}>
            {heading(t("filterHostGroup"), true)}
            {hosts.map((host, row) => choice({
              kind: "host", id: host.id, label: host.label, row, col: 1, glyph: <HostMark name={host.icon} size={15} p={p} />,
              selected: filter.hostId === host.id, onPress: () => onToggleHost(host.id),
            }))}
          </View>
        </>}
      </View>
      {providerRows > 0 && <View role="group" accessibilityLabel={t("filterProviderGroup")}
        style={{ borderTopWidth: 1, borderColor: p.guide, paddingTop: 5 }}>
        {heading(t("filterProviderGroup"), false, true)}
        {Array.from({ length: providerRows }, (_, row) => (
          <View key={row} style={{ flexDirection: "row", gap: 4, marginTop: row ? 4 : 1 }}>
            {Array.from({ length: columns }, (_, col) => {
              const id = availableProviders[row * columns + col];
              if (!id) return <View key={col} style={{ flex: 1 }} />;
              const label = id.charAt(0).toUpperCase() + id.slice(1);
              return choice({
                kind: "provider", id, label, row: topRows + row, col, glyph: <ProviderMark provider={id} p={p} />,
                selected: filter.providers.includes(id), onPress: () => onToggleProvider(id),
              });
            })}
          </View>
        ))}
      </View>}
    </View>
  );
}
