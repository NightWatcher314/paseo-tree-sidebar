import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  usePaseo,
  useTranslation,
  type AgentRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { archiveTarget, type ArchiveTarget } from "../archive";
import { confirmImpact, type ArchiveGuard, type ArchiveReview } from "./archive-guard";
import type { Palette } from "../look";
import { workspacePinKey } from "../../shared/pin-groups";
import { sidebarText } from "../sidebar-strings";
import { requestAndConfirmAiRetitle, type WorkspaceMetadataHandle } from "../../shared/retitle-signal";
import {
  formatBatchReferences,
  partitionArchiveCandidates,
  resolveBatchPinTarget,
} from "../../shared/sidebar-selection";
import type { ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";

export interface SelectedRowDescriptor {
  readonly key: string;
  readonly kind: "workspace" | "agent";
  readonly label: string;
  readonly workspaceRef: WorkspaceRef | null;
  readonly agentRef: AgentRef | null;
  readonly pinned: boolean;
  readonly pinDisabled?: boolean;
  readonly nativePinned?: boolean;
  readonly canArchive: boolean;
  readonly worktree: boolean;
  readonly hasChanges: boolean;
  readonly archiveTarget: ArchiveTarget | null;
  readonly activeTurn: boolean;
  readonly copyRefId: string;
}

export interface BatchItemResult {
  readonly key: string;
  readonly label: string;
  readonly status: "ok" | "error" | "skipped";
  readonly error?: string;
}

/** Mirrored rows share a host-scoped ref. Keep its first position in the selection. */
function uniqueTargets(items: readonly SelectedRowDescriptor[], field: "workspaceRef" | "agentRef") {
  const seen = new Set<string>();
  return items.filter(item => {
    const ref = item[field];
    if (!ref || seen.has(ref.key)) return false;
    seen.add(ref.key);
    return true;
  });
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface BatchController {
  readonly busy: boolean;
  readonly archiveOpen: boolean;
  readonly broadcastOpen: boolean;
  readonly workspaceItems: readonly SelectedRowDescriptor[];
  /** Selected workspaces whose host has a title plugin to answer AI rename. */
  readonly retitleItems: readonly SelectedRowDescriptor[];
  /** A workspace moves to the sidebar top. An agent moves to the top of its workspace. */
  readonly pinItems: readonly SelectedRowDescriptor[];
  readonly pinTarget: boolean;
  openArchive(): void;
  closeArchive(): void;
  openBroadcast(): void;
  closeBroadcast(): void;
  runPin(): void;
  runAiRetitle(): void;
  runCopyRef(): void;
  buildBatchMenuItems(): ContextMenuItem[];
}

export function useBatchController(options: {
  selectedItems: readonly SelectedRowDescriptor[];
  retitleAvailable(hostId: string | null | undefined): boolean;
  setPins(keys: readonly string[], pinned: boolean): void;
  clearSelection(): void;
  removeKeys(keys: readonly string[]): void;
}): BatchController {
  const { selectedItems, retitleAvailable, clearSelection, setPins } = options;
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const [busy, setBusy] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [broadcastOpen, setBroadcastOpen] = useState(false);

  const workspaceItems = useMemo(() => uniqueTargets(selectedItems, "workspaceRef"), [selectedItems]);
  const retitleItems = useMemo(
    () => workspaceItems.filter((item) => retitleAvailable(item.workspaceRef?.hostId)),
    [workspaceItems, retitleAvailable],
  );
  const pinItems = useMemo(
    () => selectedItems.filter(item => !item.pinDisabled && (item.agentRef !== null || item.workspaceRef !== null)),
    [selectedItems],
  );
  const pinTarget = useMemo(() => resolveBatchPinTarget(pinItems), [pinItems]);

  const runPin = useCallback(() => {
    if (busy || pinItems.length === 0) return;
    setBusy(true);
    const keys = pinItems.map((item) => item.kind === "workspace" && item.workspaceRef
      ? workspacePinKey(item.workspaceRef.key) : item.key);
    setPins(keys, pinTarget);
    void runWithConcurrency(pinItems, 4, async (item) => {
      try {
        if (!pinTarget && item.kind === "workspace" && item.workspaceRef && item.nativePinned) {
          await paseo.workspaces.ref(item.workspaceRef).setPinned(false);
        }
        return true;
      } catch {
        return false;
      }
    })
      .then((outcomes) => {
        const ok = outcomes.filter(Boolean).length;
        const failed = outcomes.length - ok;
        if (failed === 0) {
          toast.show(
            pinTarget ? te("batchPinDone", { n: ok }) : te("batchUnpinDone", { n: ok }),
          );
        } else {
          toast.error(te("batchPartialFailed", { ok, failed }));
        }
      })
      .finally(() => setBusy(false));
  }, [busy, pinItems, paseo, pinTarget, setPins, toast, te]);

  const runAiRetitle = useCallback(() => {
    if (busy || retitleItems.length === 0) return;
    setBusy(true);
    const baseNow = Date.now();
    void runWithConcurrency(retitleItems, 4, async (item, idx) => {
      try {
        return await requestAndConfirmAiRetitle(
          paseo.workspaces.ref(item.workspaceRef!) as unknown as WorkspaceMetadataHandle,
          item.agentRef?.id ?? null,
          baseNow + idx,
        );
      } catch {
        return "failed" as const;
      }
    })
      .then((outcomes) => {
        const ok = outcomes.filter((o) => o === "taken").length;
        const unanswered = outcomes.filter((o) => o === "unanswered").length;
        const failed = outcomes.length - ok - unanswered;
        if (failed === 0 && unanswered === 0) {
          toast.show(te("batchAiRetitleDone", { n: ok }));
        } else if (failed === 0 && ok === 0) {
          toast.error(te("batchAiRetitleUnanswered", { n: unanswered }));
        } else if (ok === 0 && unanswered === 0) {
          toast.error(te("aiRetitleFailed"));
        } else {
          toast.error(te("batchPartialFailed", { ok, failed: failed + unanswered }));
        }
      })
      .finally(() => setBusy(false));
  }, [busy, retitleItems, paseo, toast, te]);

  const runCopyRef = useCallback(() => {
    if (selectedItems.length === 0) return;
    const text = formatBatchReferences(selectedItems);
    copyText(text)
      .then(() => toast.show(te("batchCopiedRefs", { n: selectedItems.length })))
      .catch(() => toast.error(te("copyFailed")));
  }, [selectedItems, toast, te]);

  const openArchive = useCallback(() => {
    if (selectedItems.length > 0) setArchiveOpen(true);
  }, [selectedItems.length]);

  const openBroadcast = useCallback(() => {
    if (selectedItems.length > 0) setBroadcastOpen(true);
  }, [selectedItems.length]);

  const buildBatchMenuItems = useCallback((): ContextMenuItem[] => {
    const hasPinnable = pinItems.length > 0;
    const hasSendable = selectedItems.some((item) => item.agentRef !== null);
    const hasArchivable = selectedItems.some((item) => item.canArchive);
    const retitle: ContextMenuItem[] =
      retitleItems.length > 0
        ? [
            {
              id: "batch-ai-retitle",
              label: te("batchAiRetitle", { n: retitleItems.length }),
              icon: "Sparkles",
              disabled: busy,
              onPress: runAiRetitle,
            },
          ]
        : [];
    return [
      ...retitle,
      {
        id: "batch-pin",
        label: pinTarget
          ? te("batchPin", { n: pinItems.length })
          : te("batchUnpin", { n: pinItems.length }),
        icon: pinTarget ? "Pin" : "PinOff",
        disabled: !hasPinnable || busy,
        disabledReason: !hasPinnable ? te(selectedItems.some(item => item.pinDisabled) ? "groupBeforePin" : "batchNoWorkspaces") : undefined,
        onPress: runPin,
      },
      {
        id: "batch-broadcast",
        label: te("batchBroadcast", { n: selectedItems.length }),
        icon: "Send",
        disabled: !hasSendable || busy,
        disabledReason: !hasSendable ? te("batchNoAgents") : undefined,
        onPress: openBroadcast,
      },
      {
        id: "batch-copy-ref",
        label: te("batchCopyRef", { n: selectedItems.length }),
        icon: "Copy",
        separatorBefore: true,
        onPress: runCopyRef,
      },
      {
        id: "batch-archive",
        label: te("batchArchive", { n: selectedItems.length }),
        icon: "Archive",
        separatorBefore: true,
        danger: true,
        disabled: !hasArchivable || busy,
        disabledReason: !hasArchivable ? te("archiveBlocked") : undefined,
        onPress: openArchive,
      },
      {
        id: "batch-clear",
        label: te("batchClear"),
        icon: "X",
        separatorBefore: true,
        onPress: clearSelection,
      },
    ];
  }, [
    pinItems.length,
    retitleItems.length,
    selectedItems,
    busy,
    pinTarget,
    te,
    runAiRetitle,
    runPin,
    openBroadcast,
    runCopyRef,
    openArchive,
    clearSelection,
  ]);

  return {
    busy,
    archiveOpen,
    broadcastOpen,
    workspaceItems,
    retitleItems,
    pinItems,
    pinTarget,
    openArchive,
    closeArchive: useCallback(() => setArchiveOpen(false), []),
    openBroadcast,
    closeBroadcast: useCallback(() => setBroadcastOpen(false), []),
    runPin,
    runAiRetitle,
    runCopyRef,
    buildBatchMenuItems,
  };
}

/** Compact floating action bar pinned to the bottom of the sidebar while multi-selecting. */
export function BatchActionBar({
  count,
  totalVisible,
  controller,
  onSelectAllVisible,
  onClear,
  p,
}: {
  count: number;
  totalVisible: number;
  controller: BatchController;
  onSelectAllVisible(): void;
  onClear(): void;
  p: Palette;
}) {
  const { t: te } = useTranslation(extText);
  const hasSelection = count > 0;
  const hasPinnable = controller.pinItems.length > 0;

  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: p.guide,
        backgroundColor: p.background,
        paddingHorizontal: 10,
        paddingVertical: 8,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="CheckSquare" size={13} color={p.accent} />
          <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600" }}>
            {te("batchSelectedCount", { n: count })}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {totalVisible > 0 && count < totalVisible ? (
            <Pressable
              accessibilityRole="button"
              onPress={onSelectAllVisible}
              hitSlop={4}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ color: p.accent, fontSize: 11, fontWeight: "600" }}>
                {te("batchSelectAll")}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={onClear}
            hitSlop={4}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon name="X" size={12} color={p.muted} />
            <Text style={{ color: p.muted, fontSize: 11 }}>{te("batchClearShort")}</Text>
          </Pressable>
        </View>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
        {controller.retitleItems.length > 0 ? (
          <BarActionButton
            icon="Sparkles"
            label={te("batchAiRetitleShort")}
            disabled={controller.busy}
            onPress={controller.runAiRetitle}
            p={p}
          />
        ) : null}
        <BarActionButton
          icon={controller.pinTarget ? "Pin" : "PinOff"}
          label={controller.pinTarget ? te("batchPinShort") : te("batchUnpinShort")}
          disabled={!hasPinnable || controller.busy}
          onPress={controller.runPin}
          p={p}
        />
        <BarActionButton
          icon="Send"
          label={te("batchBroadcastShort")}
          disabled={!hasSelection || controller.busy}
          onPress={controller.openBroadcast}
          p={p}
        />
        <BarActionButton
          icon="Copy"
          label={te("batchCopyShort")}
          disabled={!hasSelection || controller.busy}
          onPress={controller.runCopyRef}
          p={p}
        />
        <BarActionButton
          icon="Archive"
          label={te("batchArchiveShort")}
          danger
          disabled={!hasSelection || controller.busy}
          onPress={controller.openArchive}
          p={p}
        />
      </View>
    </View>
  );
}

function BarActionButton({
  icon,
  label,
  danger,
  disabled,
  onPress,
  p,
}: {
  icon: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onPress(): void;
  p: Palette;
}) {
  const color = danger ? p.danger : p.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger ? p.danger : p.guide,
        backgroundColor: pressed ? p.pressed : "transparent",
        opacity: disabled ? 0.42 : 1,
      })}
    >
      <Icon name={icon} size={12} color={color} />
      <Text style={{ color, fontSize: 11, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

/** Each operation owns its checks and execution. Only explicit errors are retryable. */
function BatchDialog({
  action, items, targets = items, busy, blocked, results, execute, onClose, p, children,
}: {
  action: "archive" | "broadcast";
  items: readonly SelectedRowDescriptor[];
  targets?: readonly SelectedRowDescriptor[];
  busy: boolean;
  blocked: boolean;
  results: readonly BatchItemResult[] | null;
  execute(items: readonly SelectedRowDescriptor[]): Promise<void>;
  onClose(): void;
  p: Palette;
  children(): ReactNode;
}) {
  const { t: te } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const archive = action === "archive";
  const failedItems = useMemo(() => {
    if (!results) return [];
    const failed = new Set(results.filter(r => r.status === "error").map(r => r.key));
    return items.filter(item => failed.has(item.key));
  }, [items, results]);
  const disabled = !results && (busy || blocked || targets.length === 0);
  const danger = archive && !results;
  const primary = results ? te("batchDone")
    : busy ? (archive ? ts("archiving") : te("batchSending"))
    : te(archive ? "batchArchiveConfirm" : "batchBroadcastConfirm", { n: targets.length });
  const secondary = !results ? ts("cancel")
    : busy && !archive ? te("batchSending") : te("batchRetryFailed", { n: failedItems.length });

  return (
    <Modal
      title={te(archive ? "batchArchiveTitle" : "batchBroadcastTitle", { n: items.length })}
      icon={<Icon name={archive ? "Archive" : "Send"} size={16} color={archive ? p.danger : p.foreground} />}
      open
      onOpenChange={(nextOpen) => { if (!nextOpen && !busy) onClose(); }}
    >
      <Modal.Content>
        {results ? <ResultList results={results} p={p} /> : children()}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          {!results || failedItems.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={results ? () => void execute(failedItems) : onClose}
              style={({ pressed }) => ({
                paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8,
                borderWidth: 1, borderColor: p.guide,
                backgroundColor: pressed ? p.pressed : "transparent",
              })}
            >
              <Text style={{ color: p.foreground, fontSize: 13 }}>{secondary}</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={results ? onClose : () => void execute(targets)}
            style={({ pressed }) => ({
              paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8,
              backgroundColor: danger ? p.danger : p.foreground,
              opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: danger ? "#ffffff" : p.background, fontSize: 13, fontWeight: "600" }}>
              {primary}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

interface BatchArchiveModalProps {
  guard?: ArchiveGuard;
  inactive?: boolean;
  closedEligible?(key: string): boolean;
  open: boolean;
  items: readonly SelectedRowDescriptor[];
  onClose(): void;
  onArchivedKeys(keys: readonly string[]): void;
  p: Palette;
}

/** Confirmation + per-item result modal for archiving multiple selected rows. */
export function BatchArchiveModal(props: BatchArchiveModalProps) {
  if (!props.open) return null;
  return <BatchArchiveModalInner {...props} />;
}

function BatchArchiveModalInner({
  items,
  onClose,
  onArchivedKeys,
  closedEligible,
  guard,
  inactive = false,
  p,
}: BatchArchiveModalProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BatchItemResult[] | null>(null);
  // The dialog unmounts when closed. Freeze the selection, then re-check its safety
  // against live state when the user confirms. A newly eligible row never joins it.
  const [snapshotItems] = useState(items);
  const [review, setReview] = useState<ArchiveReview>();
  useEffect(() => {
    if (!guard) return;
    let disposed = false;
    void guard.inspect(snapshotItems.flatMap(item => item.archiveTarget ?? []), inactive)
      .then(result => { if (!disposed) setReview(result); });
    return () => { disposed = true; };
  }, [guard, inactive, snapshotItems]);

  const checking = !!guard && !review;
  const partition = useMemo(() => partitionArchiveCandidates(snapshotItems.map(item => {
    if (!item.archiveTarget || review?.get(item.archiveTarget.ref.key)?.blocked) return { ...item, canArchive: false };
    return item;
  })), [snapshotItems, review]);
  const workspaces = partition.archivable.filter(item => item.archiveTarget?.kind === "workspace");
  const impacts = workspaces.map(item => review?.get(item.key));
  const tabs = impacts.reduce((sum, impact) => sum + (impact?.tabs ?? 0), 0);
  const terminals = impacts.reduce((sum, impact) => sum + (impact?.terminals ?? 0), 0);
  const unknown = impacts.some(impact => impact?.browser === "unknown");
  const active = impacts.some(impact => impact?.browser === "active");

  async function execute(targets: readonly SelectedRowDescriptor[]) {
    if (running || checking || targets.length === 0) return;
    setRunning(true);
    const nextResults: BatchItemResult[] = [];
    const succeededKeys: string[] = [];
    const scope = targets.flatMap(item => item.archiveTarget ?? []);
    const keys = scope.filter(target => target.kind === "workspace").map(target => target.ref.key);
    const navigation = keys.length ? guard?.navigation.start(keys) : undefined;
    try {
      let fresh = await guard?.inspect(scope, inactive);
      let checkedAt = Date.now();
      for (const item of targets) {
        const target = item.archiveTarget;
        if (!target || (closedEligible && !closedEligible(item.key))) {
          nextResults.push({ key: item.key, label: item.label, status: "skipped",
            error: te(target ? "closedArchiveChanged" : "batchMissingTarget") });
          continue;
        }
        if (guard) {
          // A large inactive batch can outlive the initial browser check.
          if (inactive && Date.now() - checkedAt > 3_000) {
            fresh = await guard.inspect(scope, inactive);
            checkedAt = Date.now();
          }
          const approved = review?.get(target.ref.key);
          if (!approved || !confirmImpact(approved, fresh?.get(target.ref.key)) ||
              !guard.current(target, approved, inactive)) {
            nextResults.push({ key: item.key, label: item.label, status: "skipped", error: ts("archiveWorkspaceChanged") });
            continue;
          }
        }
        try {
          await archiveTarget(paseo, target, ts("archiveFailed"));
          if (target.kind === "workspace") navigation?.succeeded(target.ref.key);
          succeededKeys.push(item.key);
          nextResults.push({ key: item.key, label: item.label, status: "ok" });
        } catch (error) {
          nextResults.push({ key: item.key, label: item.label, status: "error",
            error: error instanceof Error ? error.message : ts("archiveFailed") });
        }
      }
    } finally {
      navigation?.finish();
      setRunning(false);
    }
    if (succeededKeys.length) onArchivedKeys(succeededKeys);
    if (succeededKeys.length === targets.length) {
      toast.show(te("batchArchiveDone", { n: succeededKeys.length }));
      onClose();
    } else {
      setResults(nextResults);
    }
  }

  return (
    <BatchDialog
      action="archive" items={snapshotItems} targets={partition.archivable} busy={running} blocked={checking}
      results={results} execute={execute} onClose={onClose} p={p}
    >
      {() => (
        <>
          <Text style={{ color: p.foreground, fontSize: 13, lineHeight: 19 }}>
            {checking ? ts("archiveChecking") : te("batchArchiveSummary", {
              archivable: partition.archivable.length,
              skipped: partition.runningSkipped.length,
            })}
          </Text>
          {!checking && workspaces.length ? (
            <Text style={{ color: p.muted, fontSize: 12, lineHeight: 18 }}>
              {[ts("archiveWorkspaceCount", { n: workspaces.length }),
                tabs ? ts("archiveWorkspaceTabs", { n: tabs }) : null,
                terminals ? ts("archiveWorkspaceTerminals", { n: terminals }) : null,
                unknown ? ts("archiveBrowserUnknown") : active ? ts("archiveBrowserStops") : null]
                .filter(Boolean).join("\n")}
            </Text>
          ) : null}
          {inactive ? <Text style={{ color: p.muted, fontSize: 12 }}>{ts("archiveInactiveNotice")}</Text> : null}
          {closedEligible ? (
            <>
              <Text style={{ color: p.warning, fontSize: 12 }}>{te("closedArchiveNotice")}</Text>
              <ScrollView style={{ maxHeight: 150 }}>
                {snapshotItems.map((item) => (
                  <Text key={item.key} numberOfLines={1} style={{ color: p.foreground, fontSize: 12, lineHeight: 20 }}>
                    {item.label}
                  </Text>
                ))}
              </ScrollView>
            </>
          ) : null}
          {partition.worktreeCount > 0 || partition.withChangesCount > 0 ? (
            <Text style={{ color: p.danger, fontSize: 12, lineHeight: 18 }}>
              {te("batchArchiveDanger", {
                worktrees: partition.worktreeCount,
                changes: partition.withChangesCount,
              })}
            </Text>
          ) : null}
          {partition.runningSkipped.length > 0 ? (
            <View
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                padding: 8,
                gap: 4,
                maxHeight: 120,
              }}
            >
              <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>
                {te("batchArchiveSkippedHeading")}
              </Text>
              <ScrollView>
                {partition.runningSkipped.map(item => {
                  const reason = review?.get(item.key)?.blocked;
                  const detail = reason === "modified" ? ts("archiveWorkspaceDirty") : reason === "covered" ? ts("archiveCovered")
                    : reason === "unknown" ? ts("archiveCheckUnknown") : reason === "pinned" ? ts("savedProjectPin") : ts("archiveAlreadyProtected");
                  return <Text key={item.key} style={{ color: p.muted, fontSize: 12 }}>· {item.label} · {detail}</Text>;
                })}
              </ScrollView>
            </View>
          ) : null}
        </>
      )}
    </BatchDialog>
  );
}

interface BatchBroadcastModalProps {
  open: boolean;
  items: readonly SelectedRowDescriptor[];
  onClose(): void;
  p: Palette;
}

/** Confirmation + message composer + per-item result modal for broadcasting to selected sessions. */
export function BatchBroadcastModal(props: BatchBroadcastModalProps) {
  if (!props.open) return null;
  return <BatchBroadcastModalInner {...props} />;
}

function BatchBroadcastModalInner({
  items,
  onClose,
  p,
}: BatchBroadcastModalProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<BatchItemResult[] | null>(null);
  // Closing unmounts the dialog. Retain the original recipients for every retry.
  const [{ sendable, skipped }] = useState(() => ({
    sendable: uniqueTargets(items, "agentRef"),
    skipped: items.filter(item => !item.agentRef),
  }));

  async function execute(targets: readonly SelectedRowDescriptor[]) {
    const text = message.trim();
    if (!text || sending || targets.length === 0) return;
    setSending(true);

    const sentResults = await runWithConcurrency<SelectedRowDescriptor, BatchItemResult>(
      targets,
      3,
      async (item) => {
        try {
          const handle = paseo.agents.ref(item.agentRef!);
          const snapshot = await handle.refresh();
          if (!snapshot || snapshot.agent.archivedAt) {
            return {
              key: item.key,
              label: item.label,
              status: "error",
              error: te("batchMissingTarget"),
            };
          }
          await handle.send(text, { activeTurnBehavior: "steer" });
          return { key: item.key, label: item.label, status: "ok" };
        } catch (error) {
          return {
            key: item.key,
            label: item.label,
            status: "error",
            error: error instanceof Error ? error.message : te("batchSendFailed"),
          };
        }
      },
    );

    const skippedResults: BatchItemResult[] = skipped.map((item) => ({
      key: item.key,
      label: item.label,
      status: "skipped",
      error: te("batchSkippedNoAgent"),
    }));

    setResults([...sentResults, ...skippedResults]);
    setSending(false);

    if (!skipped.length && sentResults.every(r => r.status === "ok")) {
      toast.show(te("batchBroadcastDone", { n: sentResults.length }));
    }
  }

  return (
    <BatchDialog
      action="broadcast" items={sendable} busy={sending} blocked={!message.trim()}
      results={results} execute={execute} onClose={onClose} p={p}
    >
      {() => (
        <>
          <TextInput
            autoFocus
            multiline
            numberOfLines={4}
            value={message}
            onChangeText={setMessage}
            placeholder={te("batchBroadcastPlaceholder")}
            placeholderTextColor={p.muted}
            editable={!sending}
            style={{
              color: p.foreground,
              fontSize: 13,
              minHeight: 88,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              textAlignVertical: "top",
            }}
          />
          <View
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              padding: 8,
              gap: 4,
              maxHeight: 150,
            }}
          >
            <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>
              {te("batchBroadcastTargets", { sendable: sendable.length, skipped: skipped.length })}
            </Text>
            <ScrollView>
              {[...sendable, ...skipped].map((item) => (
                <View
                  key={item.key}
                  style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingVertical: 2 }}
                >
                  <Text numberOfLines={1} style={{ flex: 1, color: item.agentRef ? p.foreground : p.muted, fontSize: 12 }}>
                    · {item.label}
                  </Text>
                  <Text style={{ color: item.agentRef && item.activeTurn ? p.running : p.muted, fontSize: 11 }}>
                    {!item.agentRef ? te("batchSkippedNoAgent") : item.activeTurn ? te("batchTargetRunningSteer") : te("batchTargetReady")}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </View>
        </>
      )}
    </BatchDialog>
  );
}

function ResultList({ results, p }: { results: readonly BatchItemResult[]; p: Palette }) {
  const { t: te } = useTranslation(extText);
  return (
    <ScrollView style={{ maxHeight: 220 }}>
      <View style={{ gap: 6 }}>
        {results.map((r) => {
          const icon = r.status === "ok" ? "Check" : r.status === "error" ? "CircleX" : "Minus";
          const color = r.status === "ok" ? p.success : r.status === "error" ? p.danger : p.muted;
          return (
            <View
              key={r.key}
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                paddingVertical: 4,
                borderBottomWidth: 1,
                borderBottomColor: p.guide,
              }}
            >
              <View style={{ paddingTop: 2 }}>
                <Icon name={icon} size={13} color={color} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 12, fontWeight: "500" }}>
                  {r.label}
                </Text>
                {r.error ? (
                  <Text style={{ color, fontSize: 11 }}>{r.error}</Text>
                ) : (
                  <Text style={{ color: p.muted, fontSize: 11 }}>{te("batchItemOk")}</Text>
                )}
              </View>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}
