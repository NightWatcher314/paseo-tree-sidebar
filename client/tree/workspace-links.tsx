import { memo } from "react";
import { Text, View } from "react-native";
import { useTranslation, useWorkspace, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useKeyed } from "../keyed-store";
import { ProviderMark, StatusMark } from "../marks";
import { extText } from "../sidebar/ext-strings";
import type { Ctx } from "./context";
import { ForeignProjectChip, Glyph, Row, titleStyle } from "./row";

/** A dispatch can cross projects. Only the target workspace owns its tree and pins. */
export const WorkspaceLink = memo(function WorkspaceLink({ reference, depth, ctx }: {
  reference: WorkspaceRef; depth: number; ctx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const name = useWorkspace(reference, (w) => w.title ?? w.name);
  const target = useKeyed(ctx.fullNodes, reference.key);
  const main = target?.kind === "workspace" ? target.agentKey ?? target.primaryAgentKey : undefined;
  const provider = main && ctx.agentProviders.get(main);
  const activity = useKeyed(ctx.workspaceActivity, reference.key);
  const project = ctx.workspaceProject.get(reference.key);
  if (!name) return null;
  return (
    <Row singleLine depth={depth} ctx={ctx} active={false} label={t("linkedWorkspace") + " " + name}
      onPress={() => ctx.openWorkspaceRow(reference, main ? ctx.agentRefs.get(main) : undefined)}>
      {(hovered) => (
        <>
          {provider ? <ProviderMark provider={provider} hostId={reference.hostId} p={ctx.p} />
            : <Glyph name="ArrowUpRight" ctx={ctx} />}
          <Text numberOfLines={1} style={titleStyle(ctx, hovered)}>{name}</Text>
          {activity?.map(({ bucket }) => <StatusMark key={bucket} bucket={bucket} p={ctx.p} />)}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3, maxWidth: "34%" }}>
            {provider ? <Icon name="ArrowUpRight" size={12} color={ctx.p.muted} /> : null}
            {project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null}
          </View>
        </>
      )}
    </Row>
  );
});
