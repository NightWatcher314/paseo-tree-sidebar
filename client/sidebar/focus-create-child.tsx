import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, usePaseo, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../look";
import { extText } from "./ext-strings";

interface Props {
  parent: AgentRef;
  p: Palette;
  onCreated(ref: AgentRef): void;
}

export function FocusCreateChild(props: Props) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation(extText);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("newChildSession")}
        hitSlop={6}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          padding: 5, borderRadius: 6, backgroundColor: pressed ? props.p.pressed : "transparent",
        })}
      >
        <Icon name="Plus" size={16} color={props.p.foreground} />
      </Pressable>
      {open ? <ChildDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ChildDialog({ parent, p, onCreated, onClose }: Props & { onClose(): void }) {
  const { t } = useTranslation(extText);
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(parent, (a) => ({
    workspace: a.workspace,
    title: a.title,
    provider: a.provider,
    model: a.model,
    mode: a.currentModeId,
    thinking: a.thinkingOptionId,
  }));
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const prompt = draft.trim();
  const disabled = !agent?.model || !prompt || pending;

  async function submit() {
    if (!agent?.model || !prompt || submitting.current) return;
    submitting.current = true;
    setPending(true);
    let childId: string;
    try {
      // The workspace ref routes creation to the parent's host, including remote hosts.
      const child = await paseo.workspaces.ref(agent.workspace).agents.create({
        parent: parent.id,
        config: {
          provider: `${agent.provider}/${agent.model}`,
          modeId: agent.mode ?? undefined,
          thinkingOptionId: agent.thinking ?? undefined,
        },
        prompt,
      });
      childId = child.id;
    } catch (error) {
      submitting.current = false;
      setPending(false);
      toast.error(error instanceof Error ? error.message : t("childCreateFailed"));
      return;
    }
    onClose();
    onCreated({ kind: "agent", hostId: parent.hostId, id: childId, key: JSON.stringify([parent.hostId, childId]) });
  }

  return (
    <Modal title={t("newChildSession")} open onOpenChange={(open) => { if (!open && !submitting.current) onClose(); }}>
      <Modal.Content>
        <Text numberOfLines={2} style={{ fontSize: 12, color: agent?.model ? p.muted : p.warning }}>
          {agent?.model ? [agent.title, agent.provider, agent.model, agent.mode].filter(Boolean).join(" · ") : t("childUnavailable")}
        </Text>
        <TextInput
          multiline
          autoFocus
          editable={!pending && !!agent?.model}
          placeholder={t("childPrompt")}
          placeholderTextColor={p.muted}
          value={draft}
          onChangeText={setDraft}
          style={{
            minHeight: 90, maxHeight: 200, color: p.foreground, fontSize: 14, padding: 10,
            borderRadius: 8, borderWidth: 1, borderColor: p.guide, textAlignVertical: "top",
          }}
        />
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10 }}>
          <Pressable accessibilityRole="button" disabled={pending} onPress={onClose} style={{ padding: 9 }}>
            <Text style={{ color: p.foreground, fontSize: 13 }}>{t("resetCancel")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={submit}
            style={({ pressed }) => ({
              padding: 9, borderRadius: 8, backgroundColor: p.accent, opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
            })}
          >
            <Text style={{ color: p.accentForeground, fontSize: 13 }}>
              {pending ? t("batchSending") : t("createAndSend")}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
