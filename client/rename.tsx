import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { usePaseo, useRpc, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { renameAgent } from "../shared/agent-rpc";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { TITLE_LINE, type Palette } from "./look";
import { useOwnHost } from "./own-host";
import { sidebarText } from "./sidebar-strings";
import { extText } from "./sidebar/ext-strings";

/** Longest display name the dialog takes. */
export const MAX_NAME_LENGTH = 80;

export interface RenameFallback {
  kind: "branch" | "folder";
  name: string;
}

/** Paseo derives an untitled workspace's name from its branch, or from its folder outside git. */
export function renameFallback(branch: string | null, directory: string): RenameFallback {
  if (branch) return { kind: "branch", name: branch };
  const parts = directory.split(/[\\/]/).filter(Boolean);
  return { kind: "folder", name: parts[parts.length - 1] ?? directory };
}

export interface RenameState {
  /** False when nothing can be renamed here (no target, or an agent on another host). */
  available: boolean;
  editing: boolean;
  pending: boolean;
  draft: string;
  setDraft(value: string): void;
  begin(): void;
  cancel(): void;
  save(): void;
}

/**
 * Whether this plugin's daemon can rename the agent: it sets the name through its own host's CLI,
 * so only agents on that host. Unknown while the daemon has not named its host.
 */
export function useCanRenameAgent(ref: AgentRef | null): boolean {
  const ownHost = useOwnHost();
  return !!ref && !!ownHost && ref.hostId === ownHost;
}

/**
 * An agent's name is its Paseo title too (what Paseo's tabs show). The plugin server sets it
 * through the CLI, since the SDK has no rename for agents; an agent name cannot be empty.
 */
export function useAgentRename(
  ref: AgentRef | null,
  current: string | null,
  ownHost: string | null,
): RenameState {
  const local = !!ref && !!ownHost && ref.hostId === ownHost;
  const rename = useRpc(renameAgent);
  const commit = useCallback(
    (next: string | null) => rename({ agentId: ref!.id, hostId: ref!.hostId, name: next ?? "" }),
    [rename, ref],
  );
  return useRenameWith(local ? commit : null, current, false);
}

/**
 * A workspace row's name: the workspace's Paseo title, which every client shows. When the row
 * stands for the workspace's first agent, the agent's name is set too, so the sidebar (which reads
 * the workspace title first) and Paseo's tab agree. An empty name clears the workspace title, and
 * the row falls back to the agent's name or the name Paseo derives; an agent name stays as it is.
 * An agent on another host keeps its name: only the workspace title changes.
 */
export function useCarrierRename(
  workspace: WorkspaceRef | null,
  agent: AgentRef | null,
  current: string | null,
  ownHost: string | null,
): RenameState {
  const paseo = usePaseo();
  const rename = useRpc(renameAgent);
  const agentLocal = !!agent && !!ownHost && agent.hostId === ownHost;
  const commit = useCallback(
    async (next: string | null) => {
      await paseo.workspaces.ref(workspace!).setTitle(next);
      if (next !== null && agent && agentLocal) await rename({ agentId: agent.id, hostId: agent.hostId, name: next });
    },
    [paseo, rename, workspace, agent, agentLocal],
  );
  return useRenameWith(workspace ? commit : null, current, true);
}

function useRenameWith(
  commit: ((next: string | null) => Promise<unknown>) | null,
  current: string | null,
  allowEmpty: boolean,
): RenameState {
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState("");

  const save = useCallback(() => {
    if (!commit || pending) return;
    const next = draft.trim() || null;
    if (next === current || (next === null && !allowEmpty)) {
      setEditing(false);
      return;
    }
    setPending(true);
    commit(next)
      .then(() => setEditing(false))
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : t("renameFailed"));
      })
      .finally(() => setPending(false));
  }, [commit, current, draft, pending, allowEmpty, toast, t]);

  return {
    available: commit !== null,
    editing,
    pending,
    draft,
    setDraft,
    begin: useCallback(() => {
      if (!commit) return;
      setDraft(current ?? "");
      setEditing(true);
    }, [commit, current]),
    cancel: useCallback(() => setEditing(false), []),
    save,
  };
}

/** Trailing button shown on hover, before the archive button. */
export function RenameButton({ onPress, p }: { onPress(): void; p: Palette }) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("rename")}
      hitSlop={6}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: TITLE_LINE,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <Icon name="Pencil" size={13} color={hovered ? p.foreground : p.muted} />
    </Pressable>
  );
}

/** Rendered beside the row, like the archive dialog, so its presses never reach the row. */
export function RenameModal(props: {
  state: RenameState;
  /** What Paseo names the workspace without a title (its branch, else its folder): the
   *  placeholder, and what an empty name falls back to. Absent for an agent, whose name is required. */
  fallback?: RenameFallback;
  p: Palette;
  /** Optional zero-dependency AI rename trigger (e.g. for paseo-custom-title). */
  onAiRetitle?: () => void;
}) {
  if (!props.state.editing) return null;
  return <RenameModalInner {...props} />;
}

function RenameModalInner({
  state,
  fallback,
  p,
  onAiRetitle,
}: {
  state: RenameState;
  fallback?: RenameFallback;
  p: Palette;
  onAiRetitle?: () => void;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  return (
    <Modal
      title={t("displayName")}
      icon={<Icon name="Pencil" size={16} color={p.foreground} />}
      open={state.editing}
      onOpenChange={(open) => {
        if (!open && !state.pending) state.cancel();
      }}
    >
      <Modal.Content>
        <TextInput
          autoFocus
          value={state.draft}
          onChangeText={state.setDraft}
          onSubmitEditing={state.save}
          // Long names push the project name out of Paseo's header; Paseo itself sets no limit.
          maxLength={MAX_NAME_LENGTH}
          placeholder={fallback?.name ?? ""}
          placeholderTextColor={p.muted}
          editable={!state.pending}
          returnKeyType="done"
          style={{
            color: p.foreground,
            fontSize: 14,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: p.guide,
          }}
        />
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>
          {fallback
            ? t(fallback.kind === "branch" ? "renameFallbackBranch" : "renameFallbackFolder", { name: fallback.name })
            : t("renameAgentHint")}
        </Text>
        <View
          style={{
            flexDirection: "row",
            justifyContent: onAiRetitle ? "space-between" : "flex-end",
            alignItems: "center",
            gap: 8,
            marginTop: 4,
          }}
        >
          {onAiRetitle ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={te("aiRetitle")}
              disabled={state.pending}
              onPress={() => {
                onAiRetitle();
                state.cancel();
              }}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                backgroundColor: pressed ? p.pressed : "transparent",
              })}
            >
              <Icon name="Sparkles" size={13} color={p.foreground} />
              <Text style={{ color: p.foreground, fontSize: 13 }}>{te("aiRetitle")}</Text>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("cancel")}
              disabled={state.pending}
              onPress={state.cancel}
              style={({ pressed }) => ({
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                backgroundColor: pressed ? p.pressed : "transparent",
              })}
            >
              <Text style={{ color: p.foreground, fontSize: 13 }}>{t("cancel")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("save")}
              disabled={state.pending}
              onPress={state.save}
              style={({ pressed }) => ({
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                backgroundColor: p.foreground,
                opacity: state.pending ? 0.6 : pressed ? 0.85 : 1,
              })}
            >
              <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>
                {t(state.pending ? "saving" : "save")}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
