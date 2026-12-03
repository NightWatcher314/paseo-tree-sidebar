import { useContext } from "react";
import { Pressable, Text } from "react-native";
import { useAgent, useTranslation, useWorkspace } from "@getpaseo/plugin/client";
import type { TreePointer } from "../../shared/tree";
import { ProviderMark, StatusMark, agentBucket } from "../marks";
import { sidebarText } from "../sidebar-strings";
import { renameFallback } from "../rename";
import { workspaceCustomTitle } from "../workspace-naming";
import { TrailContext, type Ctx } from "./context";
import { ProjectName, Row, titleStyle, Glyph } from "./row";

// Jumps to the root that holds these agents. Expanding the pointer lists direct links.
export function PointerRow({ pointer, scope, depth = 0, ctx }: { pointer: TreePointer; scope: string; depth?: number; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const rootRef = pointer.rootAgent ? ctx.agentRefs.get(pointer.rootAgent) : undefined;
  const agentLabel = useAgent(rootRef ?? pointer.rootAgent ?? "", (a) => a.title ?? a.provider) ?? "";
  // Named as its row shows it: a workspace row reads its workspace title first.
  const rootWorkspace = ctx.workspaceRefs.get(pointer.rootKey);
  const workspaceTitle = useWorkspace(rootWorkspace ?? "", (w) =>
    ctx.settings.groupByWorkspace ? w.title?.trim() || renameFallback(null, w.directory).name : workspaceCustomTitle(w),
  ) ?? null;
  const rootLabel = workspaceTitle || agentLabel;
  const projectRef = ctx.projectRefs.get(pointer.rootProject);
  const label = t("pointerRow", { n: pointer.agents.length, root: rootLabel });
  const listKey = `${pointer.key}\u0000${scope}`;
  const open = ctx.isGroupOpen(listKey);
  const trail = useContext(TrailContext);
  return (
    <>
      <Row depth={depth} active={false} label={label} onPress={() => ctx.reveal(pointer.rootProject, pointer.rootKey)} ctx={ctx}>
        {(hovered) => (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={t(open ? "pointerHide" : "pointerShow")}
              hitSlop={6}
              onPress={(e) => {
                e.stopPropagation();
                ctx.guard(() => ctx.toggleGroup(listKey))();
              }}
            >
              <Glyph name={open ? "ChevronDown" : "CornerUpRight"} ctx={ctx} />
            </Pressable>
            <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
              {t("pointerCount", { n: pointer.agents.length })}
              {projectRef ? <ProjectName reference={projectRef} /> : null}
              {rootLabel ? ` · ${rootLabel}` : ""}
            </Text>
          </>
        )}
      </Row>
      {open
        ? pointer.agents.map((agentKey, i) => (
            <TrailContext.Provider
              key={agentKey}
              value={{ continues: [...trail.continues, !trail.last], last: i === pointer.agents.length - 1 }}
            >
              <PointedAgentRow agentKey={agentKey} depth={depth + 1} ctx={ctx} />
            </TrailContext.Provider>
          ))
        : null}
    </>
  );
}

/** One session a pointer row lists: opens it, which also shows it under its root. */
function PointedAgentRow({ agentKey, depth, ctx }: { agentKey: string; depth: number; ctx: Ctx }) {
  const { p } = ctx;
  const reference = ctx.agentRefs.get(agentKey);
  const agent = useAgent(reference ?? agentKey, (a) => ({
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    parentAgent: a.parentAgent?.key ?? null,
  }));
  const title = agent?.title || agent?.provider || agentKey;
  const active = ctx.view.active.agent?.key === agentKey;
  return (
    <Row depth={depth} active={active} label={title} onPress={() => (reference ? ctx.view.navigation.openAgent(reference) : undefined)} ctx={ctx}>
      {(hovered) => (
        <>
          {agent ? <ProviderMark provider={agent.provider} p={p} /> : null}
          <Text numberOfLines={1} style={titleStyle(ctx, hovered, active)}>
            {title}
          </Text>
          {agent && reference ? <StatusMark bucket={agentBucket(agent, ctx.hasPendingPermission(reference))} p={p} /> : null}
        </>
      )}
    </Row>
  );
}
