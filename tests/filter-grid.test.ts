import assert from "node:assert/strict";
import { test } from "node:test";
import { extText } from "../client/sidebar/ext-strings.ts";
import { filterGridText } from "../client/sidebar/filter-grid-strings.ts";
import { createReact, findAll, loadClient, textOf } from "./helpers/client-sandbox.ts";

const longName = "A host with a very long name";
const hosts = Array.from({ length: 6 }, (_, i) => ({ id: String(i), label: i ? "Same" : longName, icon: "Bot" }));
const providers = ["claude", "codex", "pi", "another"];
const props = {
  p: { accent: "green", hover: "grey", muted: "silver", accentTint: "tint" },
  hosts, availableProviders: providers, pinned: true, compact: false,
  filter: { statuses: ["failed"], providers: ["codex", "pi"], hostId: "0" },
  counts: { needs_input: 3, failed: 0, running: 4, waiting: 3, attention: 1 },
};

function grid(os: string, overrides = {}, locale = "en") {
  const { react, mount } = createReact();
  const { FilterGrid } = loadClient("client/sidebar/filter-grid.tsx", [], {
    react, modules: {
      "react-native": { Platform: { OS: os }, Pressable: "Pressable", Text: "Text", View: "View" },
      "@getpaseo/plugin/client": {
        useTranslation: ({ resources }: { resources: Record<string, Record<string, string>> }) => ({
          t: (key: string, values?: { n: number }) => resources[locale][key].replace("{{n}}", String(values?.n)),
        }),
      },
      "./ext-strings": { extText },
      "./filter-grid-strings": { filterGridText },
      "../marks": { HostMark: "HostMark", ProviderMark: "ProviderMark", StatusGlyph: "StatusGlyph" },
      "../look": { withAlpha: (color: string) => color },
    },
  });
  const changes: string[] = [];
  const pick = (value: string) => changes.push(value);
  const mounted = mount(FilterGrid, {
    ...props, ...overrides, onTogglePin: () => pick("pin"), onToggleStatus: pick, onToggleHost: pick, onToggleProvider: pick,
  });
  const buttons = findAll(mounted.tree(), (el) => el.type === "Pressable");
  const button = (id: string) => buttons.find((el) => el.props.testID === `sidebar-filter-${id}`)!.props;
  return { buttons, button, changes, mounted };
}

test("filter choices preserve long names, selection state, icons and accessible workspace counts", () => {
  const { buttons, button, changes, mounted } = grid("web", {}, "zh-CN");
  const attributes = (id: string) => {
    const values = new Map<string, string>();
    button(id).ref({ setAttribute: (key: string, value: string) => values.set(key, value) });
    return values;
  };
  assert.deepEqual(buttons.slice(0, 5).map((node) => textOf(node)),
    ["待输入3", "失败0", "运行中4", "等回报3", "未读1"]);
  assert.equal(attributes("status-failed").get("aria-description"), "0 个工作区");
  assert.equal(attributes("host-0").get("title"), longName);
  assert.equal(button("host-0").accessibilityLabel, longName);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "HostMark" && el.props.name === "Bot").length, 6);
  assert.equal(attributes("host-1").get("aria-pressed"), "false");
  for (const id of ["host-0", "provider-codex", "provider-pi", "status-failed", "pin"]) {
    assert.equal(attributes(id).get("aria-pressed"), "true");
    button(id).onPress();
  }
  assert.deepEqual(changes, ["0", "codex", "pi", "failed", "pin"]);
});

test("arrow keys follow visual rows, including duplicate host labels, extra hosts and wrapped providers", () => {
  const { buttons, mounted } = grid("web");
  const refs = new Map<string, object>();
  let focused = "";
  for (const { props } of buttons) {
    const name = props.testID.slice("sidebar-filter-".length);
    const node = { setAttribute() {}, focus: () => { focused = name; } };
    refs.set(name, node);
    props.ref(node);
  }
  function arrow(from: string, key: string, to: string) {
    let prevented = false;
    mounted.tree().props.onKeyDown({ key, target: refs.get(from), preventDefault: () => { prevented = true; }, stopPropagation() {} });
    assert.equal(prevented, true);
    assert.equal(focused, to);
  }
  arrow("status-needs_input", "ArrowRight", "host-0");
  arrow("host-1", "ArrowDown", "host-2");
  arrow("host-5", "ArrowUp", "host-4");
  arrow("host-5", "ArrowDown", "provider-codex");
  arrow("provider-claude", "ArrowLeft", "provider-pi");
  arrow("provider-pi", "ArrowDown", "provider-another");
  arrow("provider-another", "ArrowDown", "status-needs_input");
});

test("empty groups collapse on native, keeping the pin and mobile targets without web events", () => {
  const { mounted, buttons, button } = grid("ios", { compact: true, hosts: [], availableProviders: [] });
  assert.equal(buttons.length, 6);
  assert.equal(mounted.tree().props.onKeyDown, undefined);
  assert.equal(button("pin").accessibilityLabel, "Unpin filters");
  assert.equal(button("status-failed").accessibilityState.selected, true);
  assert.equal(button("status-failed").accessibilityLabel, "Failed, Workspaces 0");
  assert.equal(button("status-waiting").style({ pressed: false, hovered: true }).minHeight, 44);
  assert.equal(button("status-waiting").style({ pressed: false, hovered: true }).backgroundColor, "transparent");
  assert.doesNotMatch(textOf(mounted.tree()), /Provider|Host/);
});

test("narrow views keep translated labels, reduce the provider columns, and preserve status selection", () => {
  const { mounted } = grid("web", { compact: true }, "ko");
  const providersPerRow = () => findAll(mounted.tree(), ({ props }) =>
    Array.isArray(props.children) && props.children[0]?.props?.testID?.startsWith("sidebar-filter-provider-"),
  ).map(({ props }) => props.children.length);
  assert.deepEqual(providersPerRow(), [3, 3]);
  mounted.tree().props.onLayout({ nativeEvent: { layout: { width: 250 } } });
  assert.deepEqual(providersPerRow(), [2, 2]);
  const items = findAll(mounted.tree(), (node) => node.type === "Pressable");
  assert.deepEqual(items.slice(0, 5).map((node) => textOf(node)),
    ["입력 대기3", "실패0", "실행 중4", "결과 대기3", "읽지 않음1"]);
  assert.equal(items[1].props.style({ pressed: false }).backgroundColor, "tint");
});
