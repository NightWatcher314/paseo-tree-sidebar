// Open workspace terminals and scripts rendered as child rows when `terminalDisplay === "rows"`.
import { memo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTerminal, useTranslation, type TerminalRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useLiveElapsed } from "./running";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { type Ctx } from "./context";
import { CardLine, CardTitle } from "./hover-card";
import { Row } from "./row";

export interface WorkspaceTerminalRowItem {
  readonly ref: TerminalRef;
  readonly isScript: boolean;
}

export const NO_TERMINAL_ITEMS: readonly WorkspaceTerminalRowItem[] = [];

function TerminalDetailLines({
  isScript,
  createdAt,
  ctx,
  t,
}: {
  isScript: boolean;
  createdAt: string | null;
  ctx: Ctx;
  t: (key: string) => string;
}) {
  const elapsed = useLiveElapsed(createdAt);
  const kindLabel = isScript ? t("terminalKindScript") : t("terminalKindTerminal");
  const meta = elapsed ? `${kindLabel} · ${elapsed}` : kindLabel;
  return (
    <CardLine icon={isScript ? "Play" : "SquareTerminal"} p={ctx.p}>
      {meta}
    </CardLine>
  );
}

/** One workspace terminal or script row; subscribes to its own TerminalRef so title updates stay local. */
export const TerminalRow = memo(function TerminalRow({
  item,
  active = false,
  depth,
  ctx,
}: {
  item: WorkspaceTerminalRowItem;
  active?: boolean;
  depth: number;
  ctx: Ctx;
}) {
  const snap = useTerminal(item.ref, (term) => ({
    title: term.title,
    isScript: term.isScript,
    createdAt: term.createdAt,
  }));
  const { t } = useTranslation(extText);
  const toast = useToast();
  const tStr = t as (key: string) => string;

  if (!snap) return null;

  const isScript = snap.isScript;
  const iconName = isScript ? "Play" : "SquareTerminal";
  const label = snap.title.trim() || (isScript ? t("terminalKindScript") : t("terminalKindTerminal"));
  const { p, g } = ctx;

  const openTerminal = () => {
    ctx.beginNavigation().navigation.openTerminal(item.ref);
  };

  const detailLines: ReactNode = (
    <TerminalDetailLines isScript={isScript} createdAt={snap.createdAt} ctx={ctx} t={tStr} />
  );

  const menu = (): ContextMenuItem[] => [
    {
      id: "open-terminal",
      label: isScript ? t("terminalOpenScript") : t("terminalOpenTerminal"),
      icon: iconName,
      onPress: openTerminal,
    },
    {
      id: "copy-title",
      label: t("runningCopyTitle"),
      icon: "Copy",
      separatorBefore: true,
      onPress: () => {
        copyText(label).then(() => toast.show(t("copiedText"))).catch(() => toast.error(t("copyFailed")));
      },
    },
  ];

  const card = () => (
    <>
      <CardTitle
        mark={
          <View style={{ width: 16, height: 18, alignItems: "center", justifyContent: "center" }}>
            <Icon name={iconName} size={13} color={p.muted} />
          </View>
        }
        title={label}
        p={p}
      />
      {detailLines}
    </>
  );

  return (
    <Row singleLine
      depth={depth}
      active={active}
      label={label}
      onPress={openTerminal}
      onLongPress={() => ctx.openContextMenu(label, 16, 16, menu(), detailLines)}
      onContextMenu={(x, y) => ctx.openContextMenu(label, x, y, menu(), detailLines)}
      card={card}
      cardAlways
      ctx={ctx}
    >
      {() => (
        <>
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name={iconName} size={13} color={p.muted} />
          </View>
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: active ? p.foreground : p.muted,
              fontWeight: active && ctx.settings.boldActiveTitle ? "600" : "400",
              fontSize: g.titleFontSize - 1,
              lineHeight: g.titleLine,
            }}
          >
            {label}
          </Text>
        </>
      )}
    </Row>
  );
});

export function TerminalMoreRow({
  hidden,
  depth,
  onPress,
  ctx,
}: {
  hidden: number;
  depth: number;
  onPress(): void;
  ctx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const label = t("terminalsMore", { n: hidden });
  return (
    <Row singleLine depth={depth} active={false} label={label} onPress={onPress} ctx={ctx}>
      {() => (
        <>
          <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Ellipsis" size={13} color={ctx.p.muted} />
          </View>
          <Text numberOfLines={1} style={{ flex: 1, color: ctx.p.muted, fontSize: ctx.g.subFontSize ?? 11, lineHeight: ctx.g.titleLine }}>
            {label}
          </Text>
        </>
      )}
    </Row>
  );
}
