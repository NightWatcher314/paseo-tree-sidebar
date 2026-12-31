import { useMemo, useRef, useState } from "react";
import { FlatList, Text, View } from "react-native";
import { useProjects, useRpc, useTranslation, useWorkspaces } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { deleteEmptyProjects } from "../../shared/project-rpc";
import { ArchiveModal } from "../archive";
import type { Palette } from "../look";
import { PROJECT_ORDER_KEY, type Saved } from "../project-order";
import { sidebarText } from "../sidebar-strings";
import { emptyProjects, type EmptyProject, type EmptyProjectScope } from "../sidebar-visibility";
import { viewOptionsText } from "./view-options-strings";

// Only mounted in the open panel or its confirmation. Never feed these groups into the foreground tree.
export function useEmptyProjects(scope?: EmptyProjectScope) {
  const hosts = scope?.ownHost ? [scope.ownHost] : [];
  const projects = useProjects({ hosts, groupBy: pr => ({ key: pr.rootPath, title: pr.displayName }) });
  const owners = useWorkspaces({ hosts, groupBy: w => w.project?.key ?? [] });
  return useMemo(() => scope ? emptyProjects(scope, projects, owners) : [], [scope, projects, owners]);
}

export function EmptyProjectsModal({ reviewed, scope, p, onClose }: {
  reviewed: readonly EmptyProject[];
  scope?: EmptyProjectScope;
  p: Palette;
  onClose(): void;
}) {
  const { t } = useTranslation(viewOptionsText);
  const { t: text } = useTranslation(sidebarText);
  const toast = useToast();
  const client = useQueryClient();
  const remove = useRpc(deleteEmptyProjects);
  const current = useEmptyProjects(scope);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);

  async function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    // Keep the review fixed. A replacement project at the same path needs a new confirmation.
    const live = new Map(current.map(project => [project.key, project]));
    const projects = reviewed.filter(({ key, hostId, projectId, rootPath }) => {
      const next = live.get(key);
      return next?.hostId === hostId && next.projectId === projectId && next.rootPath === rootPath;
    });
    const summary = (removed: number, failed: number) =>
      t("removeEmptyResult", { removed, skipped: reviewed.length - removed - failed, failed });
    try {
      if (!projects.length) {
        toast.show(summary(0, 0));
        return;
      }
      const previous = client.getQueryData<Saved>(PROJECT_ORDER_KEY);
      const { removed, failures, hiddenProjects } = await remove({
        hostId: projects[0].hostId,
        projects: projects.map(({ projectId, rootPath }) => ({ projectId, rootPath })),
      });
      client.setQueryData<Saved>(PROJECT_ORDER_KEY, saved => saved && saved.hiddenProjects === previous?.hiddenProjects
        ? { ...saved, hiddenProjects } : saved);
      const message = summary(removed, failures.length);
      const first = failures[0];
      if (first) {
        const name = projects.find(project => project.projectId === first.projectId)?.name ?? first.projectId;
        toast.error(message + "\n" + name + " · " + (first.message || text("removeProjectFailed")));
      } else toast.show(message);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : text("removeProjectFailed"));
    } finally {
      if (projects.length) void client.invalidateQueries({ queryKey: PROJECT_ORDER_KEY });
      onClose();
    }
  }

  return (
    <ArchiveModal
      state={{ confirming: true, pending, begin: () => {}, cancel: onClose, confirm }}
      title={<FlatList data={reviewed} keyExtractor={project => project.key}
        style={{ maxHeight: 220 }} initialNumToRender={6} windowSize={3}
        renderItem={({ item }) => (
          <View style={{ paddingVertical: 4 }}>
            <Text style={{ color: p.foreground, fontSize: 14, fontWeight: "600" }}>{item.name}</Text>
            <Text selectable style={{ color: p.muted, fontSize: 12 }}>{item.rootPath}</Text>
          </View>
        )} />}
      warning={t("removeEmptyBody")}
      danger p={p}
      labels={{ heading: t("removeEmptyTitle", { n: reviewed.length }), icon: "Trash2",
        confirm: text("removeProjectConfirm"), pending: text("removingProject"), cancel: text("cancel") }}
    />
  );
}
