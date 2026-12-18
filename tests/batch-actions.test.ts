import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmImpact } from "../client/sidebar/archive-guard.ts";
import { partitionArchiveCandidates } from "../shared/sidebar-selection.ts";
import { createReact, findAll, loadClient, textOf } from "./helpers/client-sandbox.ts";

type Any = any;
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function row(key: string, kind = "agent") {
  const ref = { key, kind, id: key, hostId: "host" };
  return {
    key, kind, label: key, canArchive: true, archiveTarget: { kind, ref },
    agentRef: kind === "agent" ? ref : null, workspaceRef: kind === "workspace" ? ref : null,
  };
}

function dialog(component: "BatchArchiveModal" | "BatchBroadcastModal", options: Any, paseo: Any) {
  const { react, mount } = createReact();
  const messages: string[] = [];
  let closed = 0;
  let firstEffect: (() => void) | undefined;
  const { archiveTarget } = loadClient("client/archive.tsx");
  const mod = loadClient("client/sidebar/batch-actions.tsx", [], {
    react: { ...react, useEffect: (fn: () => void) => { firstEffect ??= fn; } },
    modules: {
      "../archive": { archiveTarget },
      "./archive-guard": { confirmImpact },
      "../../shared/sidebar-selection": { partitionArchiveCandidates },
      "@getpaseo/plugin/client": {
        usePaseo: () => paseo,
        useTranslation: () => ({ t: (key: string, params?: { n: number }) => params?.n === undefined ? key : key + params.n }),
      },
      "@getpaseo/plugin/client/ui": {
        Modal: { Content: "Content" }, Icon: "Icon", TextInput: "TextInput",
        useToast: () => ({ show: (message: string) => messages.push(message) }),
      },
    },
  });
  const props = { open: true, p: {}, onClose: () => ++closed, ...options };
  const inner = mod[component](props);
  function expand(node: Any): Any {
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node?.type === "function") return expand(node.type(node.props));
    if (!node?.props?.children) return node;
    return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  }
  const mounted = mount((values: Any) => expand(inner.type(values)), props);
  firstEffect?.();
  const tree = mounted.tree;
  return {
    tree, messages, closed: () => closed,
    replaceSelection: () => mounted.update({ ...props, items: [row("arrived-later")] }),
    button: (label: string) => findAll(tree(), el => el.type === "Pressable" && textOf(el) === label)[0]?.props,
  };
}

test("archive rechecks its snapshot and retries only failures, keeping native undo scoped to successes", async () => {
  const events: string[] = [];
  const items = ["safe", "failed", "changed"].map(key => row(key, "workspace"));
  const guard = {
    inspect: async () => new Map(items.map(item => [item.key, { tabs: 0, terminals: 0, chats: 1, browser: "none" }])),
    current: (target: Any) => target.ref.key !== "changed",
    navigation: { start: (keys: string[]) => {
      events.push("begin " + keys.join(","));
      return { succeeded: (key: string) => events.push("undo " + key), finish: () => events.push("end") };
    } },
  };
  let fail = true;
  const ui = dialog("BatchArchiveModal", {
    items, guard, onArchivedKeys: (keys: string[]) => events.push("remove " + keys.join(",")),
  }, { workspaces: { ref: ({ key }: Any) => ({ archive: async () => {
    events.push("archive " + key);
    return fail && key === "failed" ? { error: "busy" } : { archivedAt: "today" };
  } }) } });
  assert.equal(ui.button("batchArchiveConfirm3").disabled, true);
  await settle();
  ui.replaceSelection();
  ui.button("batchArchiveConfirm3").onPress();
  ui.tree().props.onOpenChange(false);
  assert.equal(ui.closed(), 0);
  await settle();
  assert.deepEqual(events, ["begin safe,failed,changed", "archive safe", "undo safe", "archive failed", "end", "remove safe"]);
  assert.match(textOf(ui.tree()), /busy.*archiveWorkspaceChanged/);
  fail = false;
  ui.button("batchRetryFailed1").onPress();
  await settle();
  assert.deepEqual(events.slice(6), ["begin failed", "archive failed", "undo failed", "end", "remove failed"]);
  assert.deepEqual(ui.messages, ["batchArchiveDone1"]);
  assert.equal(ui.closed(), 1);
});

test("closed-session eligibility changes are skipped, never retried or promoted to a workspace archive", async () => {
  const ui = dialog("BatchArchiveModal", {
    items: [row("resumed")], closedEligible: () => false, onArchivedKeys: () => assert.fail(),
  }, {});
  ui.button("batchArchiveConfirm1").onPress();
  await settle();
  assert.match(textOf(ui.tree()), /closedArchiveChanged/);
  assert.equal(ui.button("batchRetryFailed1"), undefined);
  ui.button("batchDone").onPress();
  assert.equal(ui.closed(), 1);
});

test("broadcast freezes and deduplicates targets, refreshes before steering and retries only unavailable chats", async () => {
  const sent: string[] = [];
  let archived = true;
  const ui = dialog("BatchBroadcastModal", {
    items: [row("a"), row("b"), { ...row("a"), key: "mirror" }, row("empty", "workspace")],
  }, { agents: { ref: ({ key }: Any) => ({
    refresh: async () => ({ agent: { archivedAt: key === "b" && archived ? "today" : null } }),
    send: async (text: string, options: Any) => sent.push([key, text, options.activeTurnBehavior].join("/")),
  }) } });
  assert.equal(ui.button("batchBroadcastConfirm2").disabled, true);
  findAll(ui.tree(), el => el.type === "TextInput")[0]!.props.onChangeText("  hello ");
  ui.replaceSelection();
  ui.button("batchBroadcastConfirm2").onPress();
  assert.equal(ui.button("batchSending").disabled, true);
  await settle();
  assert.deepEqual(sent, ["a/hello/steer"]);
  assert.match(textOf(ui.tree()), /batchMissingTarget.*batchSkippedNoAgent/);
  archived = false;
  ui.button("batchRetryFailed1").onPress();
  assert.equal(ui.button("batchSending").disabled, true);
  await settle();
  assert.deepEqual(sent, ["a/hello/steer", "b/hello/steer"]);
  assert.match(textOf(ui.tree()), /batchSkippedNoAgent/);
  assert.equal(ui.button("batchRetryFailed1"), undefined);
  assert.deepEqual(ui.messages, []);
  assert.equal(ui.closed(), 0);
  ui.button("batchDone").onPress();
  assert.equal(ui.closed(), 1);
});

test("broadcast limits concurrent sends and keeps successful results open", async () => {
  const items = ["a", "b", "c", "d"].map(key => row(key));
  let active = 0, peak = 0;
  const ui = dialog("BatchBroadcastModal", { items }, { agents: { ref: () => ({
    refresh: async () => ({ agent: {} }),
    send: async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
    },
  }) } });
  findAll(ui.tree(), el => el.type === "TextInput")[0]!.props.onChangeText("go");
  ui.button("batchBroadcastConfirm4").onPress();
  await settle();
  assert.equal(peak, 3);
  assert.deepEqual(ui.messages, ["batchBroadcastDone4"]);
  assert.equal(ui.closed(), 0);
  assert.ok(ui.button("batchDone"));
});

test("batch rename keeps the first workspace row for each host and ignores chats", () => {
  const { useBatchController } = loadClient("client/sidebar/batch-actions.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": { usePaseo: () => ({}), useTranslation: () => ({}) },
      "@getpaseo/plugin/client/ui": { useToast: () => ({}) },
    },
  });
  const ws = row("w", "workspace");
  const remote = { ...ws, key: "remote", workspaceRef: { ...ws.workspaceRef, hostId: "other", key: "other/w" } };
  const ctrl = useBatchController({
    selectedItems: [ws, row("chat"), { ...ws, key: "mirror" }, remote],
    retitleAvailable: (host: string) => host === "other",
  });
  assert.deepEqual(Array.from(ctrl.workspaceItems, (item: Any) => item.key), ["w", "remote"]);
  assert.deepEqual(Array.from(ctrl.retitleItems, (item: Any) => item.key), ["remote"]);
});
