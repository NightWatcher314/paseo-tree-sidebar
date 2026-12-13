import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

function harness(model: string | null = "test-model") {
  const { react, mount } = createReact();
  const parent = { kind: "agent", hostId: "remote", id: "parent", key: '["remote","parent"]' };
  const workspace = { kind: "workspace", hostId: "remote", id: "workspace", key: '["remote","workspace"]' };
  const calls: unknown[] = [];
  const created: unknown[] = [];
  const errors: string[] = [];
  let closed = false;
  let response = async () => ({ id: "child" });
  const modules = {
    "@getpaseo/plugin/client": {
      useTranslation: () => ({ t: (key: string) => key }),
      useAgent(ref: unknown, select: (agent: object) => unknown) {
        assert.equal(ref, parent);
        return select({ workspace, provider: "custom", model, title: "Parent", currentModeId: "plan", thinkingOptionId: "high" });
      },
      usePaseo: () => ({
        workspaces: {
          ref(ref: unknown) {
            assert.equal(ref, workspace);
            return { agents: { create(input: unknown) { calls.push(plain(input)); return response(); } } };
          },
        },
      }),
    },
    "@getpaseo/plugin/client/ui": {
      Modal: { Content: "Content" }, Icon: "Icon", TextInput: "TextInput",
      useToast: () => ({ error: (error: string) => errors.push(error) }),
    },
  };
  const { FocusCreateChild, ChildDialog } = loadClient("client/sidebar/focus-create-child.tsx", ["ChildDialog"], { react, modules });
  const props = { parent, p: {}, onCreated: (ref: unknown) => created.push(plain(ref)) };
  const button = mount(FocusCreateChild, props);
  assert.equal(findAll(button.tree(), (el) => typeName(el) === "ChildDialog").length, 0);
  findAll(button.tree(), (el) => el.type === "Pressable")[0]!.props.onPress();
  assert.equal(findAll(button.tree(), (el) => typeName(el) === "ChildDialog").length, 1);
  const dialog = mount(ChildDialog, { ...props, onClose: () => { closed = true; } });
  return {
    dialog, calls, errors, created,
    fail() { response = async () => { throw new Error("offline"); }; },
    closed: () => closed,
    prompt: () => findAll(dialog.tree(), (el) => el.type === "TextInput")[0]!.props,
    buttons: () => findAll(dialog.tree(), (el) => el.type === "Pressable").map((el) => el.props),
  };
}

test("focus plus creates exactly one child in the parent's workspace only on explicit submit", async () => {
  const h = harness();
  assert.equal(h.buttons()[1]!.disabled, true);
  h.prompt().onChangeText("   ");
  await h.buttons()[1]!.onPress();
  h.prompt().onChangeText("  first line\nsecond line  ");
  assert.equal(h.calls.length, 0);
  const submit = h.buttons()[1]!.onPress;
  await Promise.all([submit(), submit()]);
  assert.deepEqual(h.calls, [{
    parent: "parent", config: { provider: "custom/test-model", modeId: "plan", thinkingOptionId: "high" },
    prompt: "first line\nsecond line",
  }]);
  assert.equal(h.closed(), true);
  assert.deepEqual(h.created, [{ kind: "agent", hostId: "remote", id: "child", key: '["remote","child"]' }]);
});

test("focus plus never guesses a missing model and Cancel does not send", async () => {
  const h = harness(null);
  assert.match(textOf(h.dialog.tree()), /childUnavailable/);
  h.prompt().onChangeText("task");
  assert.equal(h.buttons()[1]!.disabled, true);
  await h.buttons()[1]!.onPress();
  h.buttons()[0]!.onPress();
  assert.equal(h.closed(), true);
  assert.deepEqual(h.calls, []);
});

test("a creation error keeps the task editable without navigating or retrying", async () => {
  const h = harness();
  h.fail();
  h.prompt().onChangeText("task");
  await h.buttons()[1]!.onPress();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.errors, ["offline"]);
  assert.equal(h.closed(), false);
  assert.equal(h.prompt().value, "task");
  assert.equal(h.buttons()[1]!.disabled, false);
  assert.deepEqual(h.created, []);
});
