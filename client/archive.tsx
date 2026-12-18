import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { usePaseo, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { confirmImpact, type ArchiveGuard, type ArchiveImpact } from "./sidebar/archive-guard";
import type { Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

export type ArchiveTarget =
  | {
      kind: "workspace";
      ref: WorkspaceRef;
      worktree: boolean;
      hasChanges: boolean;
    }
  | { kind: "agent"; ref: AgentRef };

export interface ArchiveState {
  confirming: boolean;
  checking?: boolean;
  impact?: ArchiveImpact;
  pending: boolean;
  begin(): void;
  cancel(): void;
  confirm(): void;
}

/**
 * Archive is two steps: the row first asks, then archives. Paseo's own sidebar confirms risky
 * worktree archives because the host removes the worktree, uncommitted work included; here
 * every archive asks, and the question says what goes with it.
 */
export function useArchive(target: ArchiveTarget | null, guard: ArchiveGuard): ArchiveState {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const [review, setReview] = useState<{
    target: ArchiveTarget; id: number; impact?: ArchiveImpact; pending?: boolean;
  }>();
  const ticket = useRef(0);
  const kind = target?.kind;
  const key = target?.ref.key;
  // A workspace row can survive its main chat. Invalidate both checks on replacement or unmount.
  useLayoutEffect(() => {
    setReview(undefined);
    return () => { ++ticket.current; };
  }, [kind, key]);

  const current = review?.target.kind === kind && review?.target.ref.key === key ? review : undefined;
  const begin = useCallback(() => {
    if (!target) return;
    const id = ++ticket.current;
    setReview({ target, id });
    void guard.inspect([target], false).then(result => {
      if (ticket.current === id) setReview({ target, id, impact: result.get(target.ref.key) });
    });
  }, [target, guard]);

  const cancel = useCallback(() => {
    ++ticket.current;
    setReview(undefined);
  }, []);

  const confirm = useCallback(async () => {
    if (!current?.impact || current.impact.blocked || current.pending || current.id !== ticket.current) return;
    const { target, impact } = current;
    const id = ++ticket.current;
    setReview({ target, id, impact, pending: true });
    const key = target.ref.key;
    const navigation = target.kind === "workspace" ? guard.navigation.start([key]) : undefined;
    try {
      const next = (await guard.inspect([target], false)).get(key);
      if (ticket.current !== id) return;
      if (!confirmImpact(impact, next)) {
        setReview({ target, id, impact: next });
        toast.error(t("archiveWorkspaceChanged"));
        return;
      }
      await archiveTarget(paseo, target, t("archiveFailed"));
      navigation?.succeeded(key);
      toast.show(t("archiveDone"));
      if (ticket.current === id) setReview(undefined);
    } catch (error) {
      if (ticket.current === id) setReview({ target, id, impact });
      toast.error(error instanceof Error ? error.message : t("archiveFailed"));
    } finally {
      navigation?.finish();
    }
  }, [paseo, current, guard, toast, t]);

  return {
    confirming: !!current, pending: !!current?.pending, impact: current?.impact,
    checking: !!current && !current.impact, begin, cancel, confirm,
  };
}

/** The host archives all workspace members atomically from its own perspective.
 * Archiving the primary chat first would exclude it from workspace undo. */
export async function archiveTarget(paseo: ReturnType<typeof usePaseo>, target: ArchiveTarget, fallback: string) {
  if (target.kind === "workspace") {
    const result = await paseo.workspaces.ref(target.ref).archive();
    if (result.error || !result.archivedAt) throw new Error(result.error || fallback);
  } else {
    await paseo.agents.ref(target.ref).archive();
  }
}

type ArchiveModalProps = {
  state: ArchiveState;
  title: string;
  danger: boolean;
  p: Palette;
  /** Why the last attempt failed, under the warning. The dialog stays open to show it. */
  error?: string | null;
  /** Nothing to confirm (the action cannot run from here): only the cancel button is shown. */
  confirmHidden?: boolean;
  /** Overrides for dialogs other than archive, such as removing a project. */
  labels?: { heading: string; icon: string; confirm: string; pending: string; cancel: string };
} & ({ warning: string } | { target: ArchiveTarget; descendants: number });

/** Confirmation dialog. Rendered beside the row, not inside it, so presses in the dialog never
 *  reach the row's own press handler through the portal. Short-circuits when closed so idle
 *  sidebar rows never mount hidden modal subtrees. */
export function ArchiveModal(props: ArchiveModalProps) {
  if (!props.state.confirming) return null;
  return <ArchiveModalInner {...props} />;
}

function ArchiveModalInner({
  state,
  title,
  danger,
  p,
  labels,
  error,
  confirmHidden,
  ...content
}: ArchiveModalProps) {
  const { t } = useTranslation(sidebarText);
  const chat = "target" in content && content.target.kind === "agent";
  const l = labels ?? { heading: t(chat ? "archiveChat" : "archiveTitle"), icon: "Archive",
    confirm: t(chat ? "archiveChat" : "archive"), pending: t("archiving"), cancel: t("cancel") };
  let warning: string;
  if ("warning" in content) {
    warning = content.warning;
  } else {
    const { target, descendants } = content;
    const parts: string[] = [];
    if (target.kind === "workspace" && target.worktree) {
      parts.push(t(target.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"));
    }
    if (target.kind === "workspace") {
      const chats = state.impact?.chats ?? descendants;
      parts.push(chats ? t("archiveWorkspaceChats", { n: chats }) : t("archiveWorkspaceEmpty"));
    } else if (descendants > 0) parts.push(t("archiveDescendants", { n: descendants }));
    // One line per consequence: run together, the folder warnings got lost among the counts.
    warning = parts.length ? parts.map((part) => `• ${part}`).join("\n") : t("archiveMove");
  }
  const impact = state.impact;
  const destructive = danger && (!impact || ("target" in content ? content.target.kind === "workspace" && content.target.worktree : true));
  if (state.checking) warning = t("archiveChecking");
  if (impact?.tabs) warning += "\n• " + t("archiveWorkspaceTabs", { n: impact.tabs });
  const browserNotice = impact && impact.browser !== "none"
    ? t(impact.browser === "active" ? "archiveBrowserStops" : "archiveBrowserUnknown") : null;
  const blocked = impact?.blocked;
  if (blocked) error = t(blocked === "modified" ? "archiveWorkspaceDirty" : "archiveWorkspaceChanged");
  return (
    <Modal
      title={l.heading}
      icon={<Icon name={l.icon} size={16} color={danger ? p.danger : p.foreground} />}
      open={state.confirming}
      onOpenChange={(open) => {
        if (!open && !state.pending) state.cancel();
      }}
    >
      <Modal.Content>
        <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 14, fontWeight: "600" }}>
          {title}
        </Text>
        <Text style={{ color: destructive ? p.danger : p.muted, fontSize: 13, lineHeight: 19 }}>
          {warning}
        </Text>
        {impact?.terminals ? (
          <Text style={{ color: p.warning, fontSize: 13 }}>{t("archiveWorkspaceTerminals", { n: impact.terminals })}</Text>
        ) : null}
        {browserNotice ? <Text style={{ color: p.warning, fontSize: 13, lineHeight: 19 }}>{browserNotice}</Text> : null}
        {error ? (
          <Text selectable style={{ color: p.danger, fontSize: 13, lineHeight: 19 }}>
            {error}
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l.cancel}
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
            <Text style={{ color: p.foreground, fontSize: 13 }}>{l.cancel}</Text>
          </Pressable>
          {confirmHidden || state.checking || blocked ? null : <Pressable
            accessibilityRole="button"
            accessibilityLabel={l.confirm}
            disabled={state.pending}
            onPress={state.confirm}
            style={({ pressed }) => ({
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: danger ? p.danger : p.foreground,
              opacity: state.pending ? 0.6 : pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: danger ? "#ffffff" : p.background, fontSize: 13, fontWeight: "600" }}>
              {state.pending ? l.pending : l.confirm}
            </Text>
          </Pressable>}
        </View>
      </Modal.Content>
    </Modal>
  );
}
