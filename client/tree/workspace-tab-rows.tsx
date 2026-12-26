import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { isDark } from "../look";
import { useKeyed } from "../keyed-store";
import { workspaceTabRowKey } from "../row-navigation";
import { workspaceTabText } from "../sidebar/workspace-tab-strings";
import type { WorkspaceTabItem } from "../sidebar/workspace-tabs";
import { TrailContext, type Ctx } from "./context";
import { FoldGlyph, Row, titleStyle } from "./row";
import { TerminalMoreRow, TerminalRow, type WorkspaceTerminalRowItem } from "./terminal-rows";

// Draw file marks on the row's 16px grid. Reuse the same SVG objects in menus.
function fileMark(shape: string, light: string, dark: string) {
  const paint = (color: string) => ({
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${shape.replace("currentColor", color)}</svg>`,
  });
  const day = paint(light), night = paint(dark);
  return (background: string) => isDark(background) ? night : day;
}

const html = fileMark(
  '<path d="M4.7 4.4 1.3 8l3.4 3.6m6.6-7.2L14.7 8l-3.4 3.6M9.4 2.5l-2.8 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  "#b5542a", "#f59a69",
);
const markdown = fileMark(
  '<path fill="currentColor" d="M1 12.5v-9h2.25L5.2 7l2-3.5h2.2v9H7.2V7.1l-2 3.3-2-3.3v5.4zM11.7 3.5h2.1v5.1H16l-3.25 3.9L9.6 8.6h2.1z"/>',
  "#376aa8", "#80b6f4",
);
const table = fileMark(
  '<path fill="currentColor" fill-rule="evenodd" d="M3 1.5h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM2.5 5v3.25H6V5zM7.5 5v3.25h6V5zm-5 4.75V13H6V9.75zm5 0V13h6V9.75z"/>',
  "#237b60", "#6acaa7",
);

const json = fileMark(
  '<path d="M6 2Q4 2 4 4v1.5Q4 8 1.5 8 4 8 4 10.5V12q0 2 2 2m4-12q2 0 2 2v1.5Q12 8 14.5 8 12 8 12 10.5V12q0 2-2 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  "#986915", "#e4bc6e",
);
const image = fileMark(
  '<path fill="currentColor" fill-rule="evenodd" d="M3 2h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm-.5 1.5v8L6 8l2 2 3.5-4 2 2.4V3.5zM6.6 6a1.35 1.35 0 1 1-2.7 0 1.35 1.35 0 1 1 2.7 0"/>',
  "#8259ac", "#c39ae8",
);

function tabIcon(tab: WorkspaceTabItem, background: string) {
  switch (tab.panelId) {
    case "live-browser/live-browser": return "MonitorSmartphone";
    case "paseo/browser": return "Globe";
    case "paseo/pull-request": return "GitPullRequest";
    case "paseo/file": {
      const ext = /\.([a-z0-9]+)$/i.exec(tab.path ?? tab.title)?.[1]?.toLowerCase();
      switch (ext) {
        case "html": case "htm": case "xhtml": return html(background);
        case "md": case "mdx": case "markdown": return markdown(background);
        case "tsv": case "csv": case "xls": case "xlsx": case "ods": return table(background);
        case "json": case "jsonl": case "jsonc": return json(background);
        case "png": case "jpg": case "jpeg": case "gif": case "webp": case "svg": return image(background);
        case "js": case "jsx": case "ts": case "tsx": case "py": case "css": case "xml": return "FileCode";
        case "sh": case "bash": case "zsh": case "ps1": return "SquareTerminal";
        case "zip": case "gz": case "tar": case "7z": return "FileArchive";
        default: return "FileText";
      }
    }
    default: return "FileDiff";
  }
}

const WorkspaceTabRow = memo(function WorkspaceTabRow({ workspace, item, depth, focused, ctx }: {
  workspace: WorkspaceRef;
  item: WorkspaceTabItem;
  depth: number;
  focused: boolean;
  ctx: Ctx;
}) {
  const { t } = useTranslation(workspaceTabText);
  const { g, p } = ctx;
  const pending = useKeyed(ctx.activeRow, workspaceTabRowKey(workspace.key, item.id));
  const active = focused || pending === true;
  const color = active ? p.foreground : p.muted;
  const icon = tabIcon(item, p.background);
  const title = item.directory ? item.directory + item.title : item.title;
  const label = item.modified ? t("modified", { title }) : title;
  const focus = () => ctx.openWorkspaceTab(workspace, item.id);
  const close = () => ctx.closeWorkspaceTab(workspace, item.id);
  const menu = (x: number, y: number) => ctx.openContextMenu(item.path ?? label, x, y, [
    { id: "focus-tab", icon, label: t("focus"), onPress: focus },
    { id: "close-tab", icon: "X", label: t("close"), onPress: close },
  ]);
  return (
    <Row singleLine depth={depth} active={active} label={label} hint={item.path ?? undefined} ctx={ctx}
      onPress={focus} onLongPress={() => menu(16, 16)} onContextMenu={menu}>
      {(hovered) => (
        <>
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon icon={icon} size={item.path ? 16 : 14} color={active ? p.accent : p.muted} />
          </View>
          <Text numberOfLines={1} style={{
            flex: 1, color, fontSize: g.titleFontSize - 1, lineHeight: g.titleLine,
            fontWeight: active && ctx.settings.boldActiveTitle ? "600" : "400",
          }}>{item.title}</Text>
          {item.directory ? (
            <Text numberOfLines={1} ellipsizeMode="head" style={{
              maxWidth: "45%", color: p.muted, fontSize: g.subFontSize, lineHeight: g.titleLine,
            }}>{item.directory}</Text>
          ) : null}
          {item.modified ? <View style={{ height: 6, width: 6, borderRadius: 3, backgroundColor: p.accent }} /> : null}
          {hovered || ctx.compact ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("closeNamed", { title })}
              onPress={event => { event.stopPropagation(); ctx.guard(close)(); }}
              hitSlop={5} style={{ width: ctx.compact ? 28 : 20, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
              <Icon name="X" size={ctx.compact ? 15 : 13} color={p.muted} />
            </Pressable>
          ) : null}
        </>
      )}
    </Row>
  );
});

interface PanelList {
  terminals: readonly WorkspaceTerminalRowItem[];
  tabs: readonly WorkspaceTabItem[];
  focusedTerminalId?: string;
  focusedTabId?: string;
  depth: number;
  continues: readonly boolean[];
  ctx: Ctx;
}

const PAGE_SIZE = 24;

function tabPage(items: readonly WorkspaceTabItem[], requested: number) {
  const pages = Math.ceil(items.length / PAGE_SIZE);
  const page = Math.max(1, Math.min(requested, pages));
  return { visible: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pages };
}

/** Focus changes the highlighted row, never the list order or page. */
export function PanelRows({
  workspaceKey, workspace, terminals, tabs, focusedTabId, focusedTerminalId, depth, continues, last = true, ctx,
}: PanelList & {
  workspaceKey: string;
  workspace?: WorkspaceRef;
  last?: boolean;
}) {
  const { t } = useTranslation(workspaceTabText);
  // The page and terminal batch follow the workspace, so a pinned copy shows the same rows.
  const pageKey = `panel-page:${workspaceKey}`;
  const batchKey = `panel-batches:${workspaceKey}`;
  const requestedPage = useKeyed(ctx.listPages, tabs.length ? pageKey : "") ?? 1;
  const batches = useKeyed(ctx.listPages, terminals.length ? batchKey : "") ?? 1;
  const setPage = (destination: number) => ctx.setListPage(pageKey, destination);
  const { visible, page, pages } = tabPage(tabs, requestedPage);
  const limit = ctx.settings.maxRunningRows * batches;
  const hidden = limit > 0 && terminals.length > limit + 1 ? terminals.length - limit : 0;
  const shown = hidden ? terminals.slice(0, limit) : terminals;
  const control = (label: string, destination: number, last: boolean) => (
    <TrailContext.Provider value={{ continues, last }}>
      <Row singleLine depth={depth} active={false} label={label} ctx={ctx} onPress={() => setPage(destination)}>
        {() => (
          <>
            <Icon name={destination < page ? "ChevronUp" : "ChevronDown"} size={14} color={ctx.p.muted} />
            <Text numberOfLines={1} style={{ flex: 1, color: ctx.p.muted, fontSize: ctx.g.subFontSize,
              lineHeight: ctx.g.titleLine }}>{label}</Text>
          </>
        )}
      </Row>
    </TrailContext.Provider>
  );
  return (
    <>
      {shown.map((item, i) => (
        <TrailContext.Provider key={item.ref.key} value={{ continues, last: last && !tabs.length && !hidden && i === shown.length - 1 }}>
          <TerminalRow item={item} depth={depth} active={item.ref.id === focusedTerminalId} ctx={ctx} />
        </TrailContext.Provider>
      ))}
      {hidden > 0 ? (
        <TrailContext.Provider value={{ continues, last: last && !tabs.length }}>
          <TerminalMoreRow hidden={hidden} depth={depth} onPress={() => ctx.setListPage(batchKey, batches + 1)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {workspace && visible.map((item, i) => (
        <TrailContext.Provider key={item.id} value={{ continues, last: pages === 1 && i === visible.length - 1 }}>
          <WorkspaceTabRow workspace={workspace} item={item} depth={depth} ctx={ctx} focused={item.id === focusedTabId} />
        </TrailContext.Provider>
      ))}
      {page > 1 ? control(t("previous", { page: page - 1, pages }), page - 1, page === pages) : null}
      {page < pages ? control(t("next", { page: page + 1, pages }), page + 1, true) : null}
    </>
  );
}

export const WorkspacePanels = memo(function WorkspacePanels({
  workspaceKey, group, open, last, depth, continues, ctx, ...list
}: PanelList & { workspaceKey: string; group: string; open: boolean; last: boolean }) {
  const { t } = useTranslation(workspaceTabText);
  const workspace = ctx.workspaceRefs.get(workspaceKey);
  const label = t("panels", { n: list.terminals.length + list.tabs.length });
  return (
    <>
      <TrailContext.Provider value={{ continues, last }}>
        <Row singleLine depth={depth} active={false} expanded={open} label={label} onPress={() => ctx.toggleGroup(group)} ctx={ctx}>
          {(hovered) => (
            <>
              <FoldGlyph open={open} ctx={ctx} />
              <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? ctx.p.foreground : ctx.p.muted }}>
                {label}
              </Text>
            </>
          )}
        </Row>
      </TrailContext.Provider>
      {open ? (
        <PanelRows {...list} workspaceKey={workspaceKey} workspace={workspace} ctx={ctx} depth={depth + 1} continues={[...continues, !last]} />
      ) : null}
    </>
  );
});
