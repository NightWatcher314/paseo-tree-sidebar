// Presentation shared by workspace rows, nested agents and the settings sample.
// The row owns all hooks and actions. This function only arranges the data it receives.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { WorktreeInfo } from "../../shared/project-rpc";
import { shortCount } from "../../shared/sidebar-logic";
import type { SidebarGeometry, SidebarSettings } from "../../shared/sidebar-settings";
import type { Bucket, Palette, WorktreeBadgeSpec } from "../look";
import { StatusMark, WorktreeBadge, WorktreeBranchText, WorktreeMark } from "../marks";
import { SubLine } from "./row";

interface SessionContent {
  layout: SidebarSettings["rowLayout"];
  g: SidebarGeometry;
  p: Palette;
  title: ReactNode;
  status?: Bucket;
  actions?: ReactNode;
  capsule?: ReactNode;
  project?: ReactNode;
  foreign?: ReactNode;
  worktree?: { info: Extract<WorktreeInfo, { kind: "git" }>; spec: WorktreeBadgeSpec; iconOnly: boolean } | null;
  branch?: string | null;
  terminals?: ReactNode;
  diff?: { additions: number; deletions: number } | null;
  below?: ReactNode;
}

export function renderSessionContent({
  layout, g, p, title, status, actions, capsule, project, foreign, worktree, branch, terminals, diff, below,
}: SessionContent) {
  const single = layout === "single";
  const twoLines = layout === "two-line";
  const mark = status ? <StatusMark bucket={status} p={p} /> : null;
  const details = layout !== "quiet";
  const badge = details && worktree && !worktree.iconOnly
    ? single
      ? <WorktreeBadge info={worktree.info} spec={worktree.spec} p={p} />
      : <WorktreeBranchText info={worktree.info} spec={worktree.spec} p={p} />
    : null;
  const branchLine = details && branch ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
      <View style={{ flexShrink: 0 }}>
        <Icon name="GitBranch" size={12} color={p.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: g.subFontSize }}>
        {branch}
      </Text>
    </View>
  ) : null;
  const count = twoLines ? shortCount : String;
  const changes = details && diff ? (
    <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: g.subFontSize, lineHeight: twoLines ? g.subLine : g.titleLine, fontVariant: ["tabular-nums"] }}>
      <Text style={{ color: p.success }}>+{count(diff.additions)}</Text>
      <Text style={{ color: p.danger }}> -{count(diff.deletions)}</Text>
    </Text>
  ) : null;
  return (
    <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        {title}
        {single && project ? (
          <View style={{ height: g.titleLine, justifyContent: "center", maxWidth: 84 }}>{project}</View>
        ) : null}
        {details && worktree?.iconOnly ? <WorktreeMark info={worktree.info} spec={worktree.spec} p={p} /> : null}
        {single ? foreign : null}
        {single ? terminals : null}
        {single ? changes : null}
        {actions ? (
          <View style={{ flexDirection: "row", gap: 2 }}>
            {actions}
            {status === "needs_input" ? mark : null}
          </View>
        ) : mark}
        {capsule}
      </View>
      {single ? badge : null}
      {twoLines && (project || foreign || badge || branchLine || terminals || changes) ? (
        <SubLine
          height={g.subLine}
          left={<>{project}{foreign}{badge}{branchLine}</>}
          right={<>{terminals}{changes}</>}
        />
      ) : null}
      {below}
      {single ? branchLine : null}
    </View>
  );
}

/** Pressable in the tree and read-only in the settings sample. */
export function TerminalCount({
  icon, count, height, g, p, action,
}: {
  icon: string;
  count: number;
  height: number;
  g: SidebarGeometry;
  p: Palette;
  action?: { label: string; open(): void };
}) {
  const style = { flexDirection: "row", alignItems: "center", gap: 2, height } as const;
  const content = (
    <>
      <Icon name={icon} size={11} color={p.muted} />
      <Text style={{ fontSize: g.subFontSize, color: p.muted, fontVariant: ["tabular-nums"] }}>{count}</Text>
    </>
  );
  return action ? (
    <Pressable accessibilityRole="button" accessibilityLabel={action.label} hitSlop={4} onPress={action.open} style={style}>
      {content}
    </Pressable>
  ) : <View style={style}>{content}</View>;
}
