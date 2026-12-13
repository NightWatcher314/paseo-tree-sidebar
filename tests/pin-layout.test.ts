import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPinLayout, neighborBefore, pinActivity } from "../shared/pin-layout.ts";
import { workspacePinKey } from "../shared/pin-groups.ts";
import type { TreeNode } from "../shared/tree.ts";
import type { AgentStatusEntry } from "../shared/session-status.ts";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox.ts";
import * as actions from "../shared/pin-groups.ts";
import * as layout from "../shared/pin-layout.ts";

const child: TreeNode = { kind: "agent", ownsWorkspace: false, key: "child", children: [] };
const parent: TreeNode = { kind: "workspace", key: "w", agentKey: "parent", children: [child] };
const nodes = new Map<string, TreeNode>([["w", parent], ["child", child]]);
const workspaces = new Map([["parent", "w"], ["child", "w"], ["hidden", "h"]]);
const carriers = new Map([["w", "parent"], ["h", "hidden"]]);
const pinned = ["parent", "child", "hidden", "offline"];
const legacy = [{ key: "w" }, { key: "empty" }];
const group = { id: "a", name: "Group A", keys: ["child", "parent", "offline"], collapsed: false };

test("existing pins retain newest-first order, legacy rows and hidden workspace carriers", () => {
  const { sections, loose } = buildPinLayout([], pinned, legacy, workspaces, carriers, nodes);
  assert.deepEqual(sections, []);
  assert.deepEqual(loose.map((item) => item.key), ["hidden", "child", "parent", "ws:empty"]);
  assert.equal(loose[0]!.node.kind, "workspace");
  assert.equal(loose[0]!.agentKey, "hidden");
  assert.equal(loose[2]!.node, parent);
  assert.equal(loose[3]!.agentKey, null);
});

test("group totals deduplicate overlapping branches and never mutate the source tree", () => {
  const second = { id: "b", name: "Empty", keys: [workspacePinKey("empty")], collapsed: true };
  const { sections, loose } = buildPinLayout([group, second], pinned, legacy, workspaces, carriers, nodes);
  assert.deepEqual(sections[0]!.members.map((m) => m.key), ["child", "parent"]);
  assert.equal(sections[1]!.members[0]!.key, "ws:empty");
  assert.deepEqual(loose.map((m) => m.key), ["hidden"]);
  const statuses = new Map<string, AgentStatusEntry>([
    ["parent", { bucket: "waiting", activeTurn: false }], ["child", { bucket: "running", activeTurn: true }],
  ]);
  assert.deepEqual(pinActivity(sections[0]!.members, statuses),
    { running: 1, waiting: 1, needs_input: 0, attention: 0, failed: 0 });
  assert.equal(parent.children[0], child);
  assert.deepEqual(group.keys, ["child", "parent", "offline"]);
});

test("menu moves use stable neighbors and disable unavailable directions", () => {
  const keys = ["a", "b", "c", "d"];
  assert.equal(neighborBefore(keys, "b", -1), "a");
  assert.equal(neighborBefore(keys, "b", 1), "d");
  assert.equal(neighborBefore(keys, "c", 1), null);
  assert.equal(neighborBefore(keys, "a", -1), undefined);
  assert.equal(neighborBefore(keys, "d", 1), undefined);
});

test("a pin chooser opens the initial create form, trims the name and does not commit by itself", () => {
  const { react, mount } = createReact();
  const { PinDialog } = loadClient("client/sidebar/pin-dialog.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Modal: { Content: "Content" }, TextInput: "TextInput", Icon: "Icon" },
      "../../shared/pin-groups": { ...actions, newPinGroupId: () => "first" },
      "../../shared/pin-layout": layout,
    },
  });
  const edits: unknown[] = [];
  const dialog = mount(PinDialog, {
    dialog: { kind: "choose", label: "An agent", key: "child" }, sections: [], p: {},
    edit: (action: unknown) => edits.push(plain(action)), close: () => edits.push("closed"),
  });
  const input = () => findAll(dialog.tree(), (el) => el.type === "TextInput")[0]!;
  input().props.onSubmitEditing();
  assert.deepEqual(edits, []);
  input().props.onChangeText("   Test   ");
  input().props.onSubmitEditing();
  assert.deepEqual(edits, [{ type: "create", key: "child", name: "Test", id: "first" }, "closed"]);
});
