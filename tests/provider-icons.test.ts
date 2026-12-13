import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PROVIDER_COLORS, providerColor } from "../client/provider-icons.ts";
import { loadClient, walk, type El } from "./helpers/client-sandbox.ts";

const PALETTE = {
  bg: "#111",
  fg: "#eee",
  muted: "#888",
  subtle: "#666",
  border: "#333",
  accent: "#38f",
  accentBg: "#123",
  hover: "#222",
  selected: "#234",
  danger: "#e44",
  warning: "#ea0",
  success: "#2c6",
  info: "#4af",
  badgeBg: "#222",
  worktreePalette: ["#38f", "#2c6", "#ea0", "#e44"],
};

describe("providerColor", () => {
  test("returns brand tint colors for tinted providers and custom aliases", () => {
    assert.equal(providerColor("claude"), PROVIDER_COLORS.claude);
    assert.equal(providerColor("Claude"), "#d97757");
    assert.equal(providerColor("claude-pb1"), "#d97757");
    assert.equal(providerColor("anthropic"), "#d97757");
    assert.equal(providerColor("antigravity"), "#3186ff");
    assert.equal(providerColor("agy-work"), "#3186ff");
    assert.equal(providerColor("gemini"), "#4285f4");
    assert.equal(providerColor("gemini-2.5"), "#4285f4");
  });

  test("returns null for untinted or empty provider ids", () => {
    assert.equal(providerColor(""), null);
    assert.equal(providerColor("   "), null);
    assert.equal(providerColor("codex"), null);
    assert.equal(providerColor("hermes"), null);
    assert.equal(providerColor("unknown-provider"), null);
  });
});

describe("ProviderMark component", () => {
  function loadMarks() {
    return loadClient("client/marks.tsx", [], {
      modules: {
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (k: string) => k }) },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", ProviderIcon: "ProviderIcon" },
        "./look": { ROW: { gap: 2 }, TITLE_LINE: 18, worktreeColor: () => "#38f" },
        "./provider-icons": { providerColor },
        "./sidebar-strings": { sidebarText: {} },
      },
    });
  }

  test("delegates tinted providers to Paseo native ProviderIcon with brand tint", () => {
    const { ProviderMark } = loadMarks();
    const tree = ProviderMark({ provider: "claude-pb1", hostId: "h1", p: PALETTE });
    const icons: El[] = [];
    walk(tree, (el) => {
      if (el.type === "Icon" || el.type === "ProviderIcon") icons.push(el);
    });
    assert.equal(icons.length, 1);
    assert.equal(icons[0].type, "ProviderIcon");
    assert.equal(icons[0].props.provider, "claude-pb1");
    assert.equal(icons[0].props.hostId, "h1");
    assert.equal(icons[0].props.size, 15);
    assert.equal(icons[0].props.color, "#d97757");
  });

  test("delegates untinted and plugin providers to Paseo native ProviderIcon with muted color", () => {
    const { ProviderMark } = loadMarks();
    const tree = ProviderMark({ provider: "hermes-local", hostId: "host-42", p: PALETTE });
    const icons: El[] = [];
    walk(tree, (el) => {
      if (el.type === "Icon" || el.type === "ProviderIcon") icons.push(el);
    });
    assert.equal(icons.length, 1);
    assert.equal(icons[0].type, "ProviderIcon");
    assert.equal(icons[0].props.provider, "hermes-local");
    assert.equal(icons[0].props.hostId, "host-42");
    assert.equal(icons[0].props.size, 15);
    assert.equal(icons[0].props.color, PALETTE.muted);
  });
});
