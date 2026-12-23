import { memo, useLayoutEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import { useRpc, useTranslation, type PluginSidebarViewProps, type ProjectRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { undoWorkspaceArchive } from "../../shared/archive-undo";
import { isNoProjectKey } from "../../shared/tree";
import { createKeyedStore, useKeyed, type KeyedStore } from "../keyed-store";
import type { Palette } from "../look";
import { sidebarText } from "../sidebar-strings";

interface ArchiveSnapshot {
  view: Pick<PluginSidebarViewProps, "active" | "navigation">;
  workspaceRefs: ReadonlyMap<string, WorkspaceRef>;
  workspaceProject: ReadonlyMap<string, string>;
  projects: readonly ProjectRef[];
}

export interface ArchiveNavigation {
  /** Only workspace archives participate. A chat archive leaves tab selection to Paseo. */
  start(workspaceKeys: Iterable<string>): {
    succeeded(workspaceKey: string): void;
    finish(): void;
  };
  /** User navigation can precede the host route update by several frames. */
  leave(): void;
  recovery: KeyedStore<Recovery>;
  openRecovery(ref: WorkspaceRef): void;
}

const RECOVERY = "workspace";
const RECOVERY_MS = 10_000;

type Recovery = WorkspaceRef & {
  phase: "undo" | "pending" | "manual";
  targets: readonly WorkspaceRef[];
};

type ArchiveState = ArchiveSnapshot & {
  navigationFailed(): void;
  undo(ref: WorkspaceRef): Promise<boolean>;
  reportUndo(restored: number, unknown: number): void;
};

function createArchiveNavigation() {
  let current: ArchiveState | null = null;
  let lifetime = 0;
  let revision = 0;
  // Actual host visits only. Insertion order keeps the last visit to each live workspace.
  const visits = new Set<string>();
  const recovery = createKeyedStore<Recovery>();
  let returnRoute: { origin: WorkspaceRef; destination: string | undefined } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearRecovery() {
    clearTimeout(timer);
    timer = undefined;
    returnRoute = null;
    recovery.setMap(new Map());
  }

  function offer(targets: readonly WorkspaceRef[], phase: Recovery["phase"]) {
    clearTimeout(timer);
    const offer: Recovery = { ...targets[0], phase, targets };
    recovery.setMap(new Map([[RECOVERY, offer]]));
    if (phase !== "pending") timer = setTimeout(clearRecovery, RECOVERY_MS);
    return offer;
  }

  function update(next: ArchiveState) {
    const key = next.view.active.workspace?.key;
    if (current?.workspaceRefs !== next.workspaceRefs) {
      for (const visited of visits) {
        if (visited !== key && !next.workspaceRefs.has(visited)) visits.delete(visited);
      }
    }
    if (key !== current?.view.active.workspace?.key) {
      revision++;
      if (returnRoute?.destination !== key) returnRoute = null;
      if (key) {
        visits.delete(key);
        visits.add(key);
      }
    }
    current = next;
  }

  function open(target: ProjectRef | WorkspaceRef) {
    if (!current) return;
    revision++;
    try {
      if (target.kind === "project") current.view.navigation.openProject(target);
      else current.view.navigation.openWorkspace(target);
    } catch {
      returnRoute = null;
      current.navigationFailed();
    }
  }

  const navigation: ArchiveNavigation = {
    leave() { revision++; returnRoute = null; },
    start(workspaceKeys) {
      const keys = new Set(workspaceKeys);
      const active = current?.view.active.workspace;
      const origin = active && keys.has(active.key) ? active : null;
      // Archiving removes these refs before the RPC may even have returned.
      const projectKey = origin && current?.workspaceProject.get(origin.key);
      const targets = new Map<string, WorkspaceRef>();
      for (const key of keys) {
        const ref = key === origin?.key ? origin : current?.workspaceRefs.get(key);
        if (ref) targets.set(key, ref);
      }
      const startedAt = revision;
      const mount = lifetime;
      const archived = new Set<WorkspaceRef>();
      let finished = false;
      return {
        succeeded(key) {
          if (finished || lifetime !== mount || !keys.has(key)) return;
          visits.delete(key);
          const ref = targets.get(key);
          if (ref) archived.add(ref);
        },
        finish() {
          if (finished) return;
          finished = true;
          if (!current || lifetime !== mount || archived.size === 0) return;
          returnRoute = null;
          offer([...archived], "undo");

          if (!origin || !archived.has(origin) || revision !== startedAt) return;
          const { view, workspaceRefs, workspaceProject, projects } = current;
          if (view.active.workspace?.key !== origin.key) return;
          let last: WorkspaceRef | undefined;
          let lastOnHost: WorkspaceRef | undefined;
          for (const key of visits) {
            const ref = workspaceRefs.get(key);
            if (!ref || ref.hostId !== origin.hostId) continue;
            lastOnHost = ref;
            if (projectKey && workspaceProject.get(key) === projectKey) last = ref;
          }
          // No target tab: the host reveals the workspace with its existing focus intact.
          const destination = last
            ?? projects.find((p) => p.key === projectKey && p.hostId === origin.hostId)
            ?? (projectKey && isNoProjectKey(projectKey) ? lastOnHost : undefined);
          if (!destination) {
            if (projectKey && isNoProjectKey(projectKey)) return;
            return current.navigationFailed();
          }
          returnRoute = { origin, destination: destination.kind === "project" ? undefined : destination.key };
          open(destination);
        },
      };
    },
    recovery,
    async openRecovery(ref) {
      const entry = recovery.get(RECOVERY);
      if (!current || entry !== ref || entry.phase === "pending") return;
      if (entry.phase === "manual") {
        clearRecovery();
        open(entry.targets[0]);
        return;
      }
      const pending = offer(entry.targets, "pending");
      const { undo } = current;
      const unknown: WorkspaceRef[] = [];
      // Each remote operation borrows a routed connection. Keep large selections bounded.
      for (let i = 0; i < entry.targets.length; i += 4) {
        const group = entry.targets.slice(i, i + 4);
        const results = await Promise.allSettled(group.map(undo));
        results.forEach((result, index) => {
          if (result.status !== "fulfilled" || !result.value) unknown.push(group[index]);
        });
      }
      if (!current || recovery.get(RECOVERY) !== pending) return;
      const route = returnRoute;
      clearRecovery();
      current.reportUndo(entry.targets.length - unknown.length, unknown.length);
      if (unknown.length === 1) offer(unknown, "manual");
      // An explicit manual action can always navigate. Automatic return is only for the
      // original workspace while the user is still at our own post-archive destination.
      if (!unknown.length && route && route.destination === current.view.active.workspace?.key) open(route.origin);
    },
  };

  function dispose() {
    current = null;
    lifetime++;
    clearRecovery();
    visits.clear();
  }
  return { update, dispose, navigation };
}

export function useArchiveNavigation(snapshot: ArchiveSnapshot): ArchiveNavigation {
  const [controller] = useState(createArchiveNavigation);
  const toast = useToast();
  const undo = useRpc(undoWorkspaceArchive);
  const { t } = useTranslation(sidebarText);
  useLayoutEffect(() => controller.update({
    ...snapshot,
    navigationFailed: () => toast.error(t("archiveNavigationFailed")),
    undo: async ({ hostId, id }) => (await undo({ hostId, workspaceId: id })).done,
    reportUndo(restored, unknown) {
      if (unknown) toast.error(t("archiveUndoUnconfirmed", { n: unknown }));
      else toast.show(t("archiveUndoDone", { n: restored }));
    },
  }));
  useLayoutEffect(() => controller.dispose, [controller]);
  return controller.navigation;
}

export const ArchiveRecovery = memo(function ArchiveRecovery({ navigation, p }: {
  navigation: ArchiveNavigation;
  p: Palette;
}) {
  const ref = useKeyed(navigation.recovery, RECOVERY);
  const { t } = useTranslation(sidebarText);
  if (!ref) return null;
  const label = ref.phase === "manual" ? t("archiveRecoveryOpen")
    : ref.phase === "pending" ? t("archiveUndoPending")
    : ref.targets.length === 1 ? t("archiveUndoOne") : t("archiveUndoMany", { n: ref.targets.length });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={ref.phase === "pending"}
      onPress={() => navigation.openRecovery(ref)}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12,
        minHeight: 44, paddingVertical: 8, borderTopWidth: 1, borderTopColor: p.guide,
        backgroundColor: pressed ? p.pressed : p.background,
      })}
    >
      <Icon name="ArchiveRestore" size={15} color={p.accentText} />
      <Text style={{ color: p.accentText, fontWeight: "500", fontSize: 13, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
});
