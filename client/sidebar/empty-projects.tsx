import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { FlatList, Text, View } from "react-native";
import { useProjects, useRpc, useTranslation, useWorkspaces } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { deleteEmptyProjects, EMPTY_PROJECT_BATCH_SIZE, type HiddenProject } from "../../shared/project-rpc";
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
  const index = useMemo(() => new Map(current.map(project => [project.key, project])), [current]);
  const live = useRef(index);
  useLayoutEffect(() => {
    live.current = index;
    return () => { live.current = new Map(); };
  }, [index]);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);

  async function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    const previous = client.getQueryData<Saved>(PROJECT_ORDER_KEY);
    let hiddenProjects: HiddenProject[] | undefined;
    let submitted = false;
    let removed = 0;
    let failed = 0;
    let unconfirmed = 0;
    let detail = "";
    try {
      for (let offset = 0; offset < reviewed.length; offset += EMPTY_PROJECT_BATCH_SIZE) {
        // Keep the review fixed, but check identity and eligibility again before each call.
        const batch = reviewed.slice(offset, offset + EMPTY_PROJECT_BATCH_SIZE).filter(({ key, hostId, projectId, rootPath }) => {
          const next = live.current.get(key);
          return next?.hostId === hostId && next.projectId === projectId && next.rootPath === rootPath;
        });
        if (!batch.length) continue;
        submitted = true;
        const name = (id: string) => batch.find(project => project.projectId === id)?.name ?? id;
        try {
          const result = await remove({
            hostId: batch[0].hostId,
            projects: batch.map(({ projectId, rootPath }) => ({ projectId, rootPath })),
          });
          removed += result.removed;
          failed += result.failures.length;
          hiddenProjects = result.hiddenProjects ?? hiddenProjects;
          const archived = result.archivedWorkspaces;
          if (archived) {
            detail = t("removeEmptyArchived", { name: name(archived.projectId), n: archived.ids.length });
            break;
          }
          if (result.stopped) {
            if (result.unconfirmedProjectId) unconfirmed = 1;
            detail = t(result.stopped === "timeout" ? "removeEmptyTimeout" : "removeEmptyStopped");
            if (result.unconfirmedProjectId) detail += " · " + name(result.unconfirmedProjectId);
            break;
          }
          const first = result.failures[0];
          if (first && !detail) detail = name(first.projectId) + " · " + (first.message || text("removeProjectFailed"));
        } catch (error) {
          // A lost response cannot tell us which of these removals reached the daemon.
          unconfirmed = batch.length;
          detail = error instanceof Error && error.message ? error.message : text("removeProjectFailed");
          break;
        }
      }
      if (hiddenProjects) client.setQueryData<Saved>(PROJECT_ORDER_KEY, saved => saved && saved.hiddenProjects === previous?.hiddenProjects
        ? { ...saved, hiddenProjects } : saved);
      const skipped = reviewed.length - removed - failed - unconfirmed;
      let message = t("removeEmptyResult", { removed, skipped, failed });
      if (unconfirmed) message += " · " + t("removeEmptyUnconfirmed", { n: unconfirmed });
      if (detail) toast.error(message + "\n" + detail);
      else toast.show(message);
    } finally {
      if (submitted) void client.invalidateQueries({ queryKey: PROJECT_ORDER_KEY });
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
