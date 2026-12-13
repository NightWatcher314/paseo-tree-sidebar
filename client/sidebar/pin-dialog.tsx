import { useCallback, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { newPinGroupId, PIN_GROUP_NAME_LIMIT, validPinGroupName, workspacePinKey, type PinGroup, type PinGroupAction } from "../../shared/pin-groups";
import { neighborBefore, type PinSection } from "../../shared/pin-layout";
import type { Palette } from "../look";
import { sidebarText } from "../sidebar-strings";
import { extText } from "./ext-strings";

export type PinDialogState =
  | { kind: "choose"; key: string; label: string }
  | { kind: "create"; key?: string }
  | { kind: "rename"; group: PinGroup }
  | { kind: "delete"; group: PinGroup };

export function usePinDialog(edit: (action: PinGroupAction) => void) {
  const [dialog, showDialog] = useState<PinDialogState | null>(null);
  const choosePinGroup = useCallback((key: string, label: string) => showDialog({ kind: "choose", key, label }), []);
  const forgetWorkspacePin = useCallback((key: string) => {
    edit({ type: "move-pin", groupId: null, key: workspacePinKey(key) });
  }, [edit]);
  return { dialog, showDialog, choosePinGroup, forgetWorkspacePin };
}

export function PinDialog({ dialog, sections, edit, close, p }: {
  dialog: PinDialogState;
  sections: readonly PinSection[];
  edit(action: PinGroupAction): void;
  close(): void;
  p: Palette;
}) {
  const { t } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const groups = sections.map((section) => section.group);
  const [creating, setCreating] = useState(dialog.kind === "create" || (dialog.kind === "choose" && !groups.length));
  const [draft, setDraft] = useState(dialog.kind === "rename" ? dialog.group.name : "");
  const source = dialog.kind === "choose" ? sections.find(({ group }) => group.keys.includes(dialog.key)) : undefined;
  const deleting = dialog.kind === "delete";
  const title = deleting ? t("pinGroupDelete") : creating ? t("pinGroupCreate")
    : dialog.kind === "rename" ? t("pinGroupRename") : t("pinGroupChoose");
  const valid = deleting || validPinGroupName(groups, draft, dialog.kind === "rename" ? dialog.group.id : undefined);
  const apply = (action: PinGroupAction) => {
    edit(action);
    close();
  };
  const save = () => {
    if (!valid) return;
    if (dialog.kind === "delete") apply({ type: "delete", id: dialog.group.id });
    else if (dialog.kind === "rename") apply({ type: "rename", id: dialog.group.id, name: draft.trim() });
    else apply({ type: "create", id: newPinGroupId(), name: draft.trim(), key: dialog.key });
  };
  const option = (icon: string, label: string, onPress: () => void, selected = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }}
      onPress={onPress} style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        minHeight: 38, paddingHorizontal: 10, gap: 9, borderRadius: 7, alignItems: "center", flexDirection: "row",
        backgroundColor: pressed || hovered ? p.hover : selected ? p.accentTint : "transparent",
      })}>
      <Icon name={icon} size={15} color={selected ? p.accent : p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, color: p.foreground, fontSize: 13 }}>{label}</Text>
      {selected ? <Icon name="Check" size={14} color={p.accent} /> : null}
    </Pressable>
  );
  const choosing = dialog.kind === "choose" && !creating;
  return (
    <Modal title={title} open onOpenChange={(open) => { if (!open) close(); }}>
      <Modal.Content contentContainerStyle={{ gap: 10, padding: 14 }}>
        {dialog.kind === "choose" ? <Text numberOfLines={2} style={{ color: p.muted, fontSize: 12 }}>{dialog.label}</Text> : null}
        {choosing ? (
          <>
            <ScrollView style={{ maxHeight: 260 }}>
              {groups.map((group) => (
                <View key={group.id}>
                  {option("Folder", group.name, () => {
                    if (source?.group.id === group.id) close();
                    else apply({ type: "move-pin", key: dialog.key, groupId: group.id });
                  }, source?.group.id === group.id)}
                </View>
              ))}
            </ScrollView>
            {option("FolderPlus", t("pinGroupCreate"), () => setCreating(true))}
            {source ? (
              <View style={{ borderTopWidth: 1, borderColor: p.guide, paddingTop: 4 }}>
                {([-1, 1] as const).map((direction) => {
                  const beforeKey = neighborBefore(source.members.map((m) => m.key), dialog.key, direction);
                  if (beforeKey === undefined) return null;
                  return <View key={direction}>{option(direction < 0 ? "ArrowUp" : "ArrowDown", ts(direction < 0 ? "moveUp" : "moveDown"),
                    () => apply({ type: "move-pin", key: dialog.key, groupId: source.group.id, beforeKey }))}</View>;
                })}
                {option("FolderMinus", t("pinGroupRemove"), () => apply({ type: "move-pin", key: dialog.key, groupId: null }))}
              </View>
            ) : null}
          </>
        ) : deleting ? (
          <Text style={{ color: p.foreground, fontSize: 13, lineHeight: 20 }}>{t("pinGroupDeleteHint", { name: dialog.group.name })}</Text>
        ) : (
          <>
            <TextInput autoFocus value={draft} onChangeText={setDraft} onSubmitEditing={save}
              accessibilityLabel={t("pinGroupName")} maxLength={PIN_GROUP_NAME_LIMIT}
              placeholder={t("pinGroupName")} placeholderTextColor={p.muted}
              style={{ borderRadius: 8, borderWidth: 1, borderColor: p.guide, padding: 10, color: p.foreground, fontSize: 14 }} />
            {draft.trim() && !valid ? <Text style={{ color: p.danger, fontSize: 12 }}>{t("pinGroupDuplicate")}</Text> : null}
          </>
        )}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 10 }}>
          <Pressable accessibilityRole="button" onPress={close} style={{ padding: 9 }}>
            <Text style={{ color: p.foreground, fontSize: 13 }}>{ts("cancel")}</Text>
          </Pressable>
          {!choosing ? (
            <Pressable accessibilityRole="button" disabled={!valid} onPress={save}
              style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 7, backgroundColor: deleting ? p.danger : p.accent, opacity: valid ? 1 : 0.45 }}>
              <Text style={{ color: deleting ? "#ffffff" : p.accentForeground, fontSize: 13 }}>
                {deleting ? t("pinGroupDelete") : ts("save")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </Modal.Content>
    </Modal>
  );
}
