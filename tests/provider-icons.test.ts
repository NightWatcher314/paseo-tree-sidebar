import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { CLAUDE_LOGO, PROVIDER_MARKS, providerMark } from "../client/provider-icons.ts";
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

describe("providerMark", () => {
  test("every built-in mark passes Paseo's SVG validator and tints with currentColor", () => {
    const entries = [...Object.entries(PROVIDER_MARKS), ["CLAUDE_LOGO", { svg: CLAUDE_LOGO, color: "#d97757" }] as const];
    for (const [id, mark] of entries) {
      assert.equal(findSvgIconProblem(mark.svg), null, `${id} should pass findSvgIconProblem`);
      assert.match(mark.svg, /viewBox="[^"]+"/, `${id} should declare a viewBox`);
      assert.match(mark.svg, /currentColor/, `${id} should tint through currentColor`);
      const nonCurrentColor = [...mark.svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)]
        .map((m) => m[1])
        .filter((v) => v !== "currentColor" && v !== "none");
      assert.deepEqual(nonCurrentColor, [], `${id} should not hardcode non-currentColor fills/strokes`);
    }
  });

  test("resolves Paseo native, bundled-plugin, and common ACP providers", () => {
    const expected = [
      "claude",
      "codex",
      "antigravity",
      "agy",
      "copilot",
      "github-copilot",
      "github-copilot-cli",
      "opencode",
      "pi",
      "pi-acp",
      "omp",
      "oh-my-pi",
      "kiro",
      "minimax",
      "minimax-code",
      "hermes",
      "fx",
      "goose",
      "hoplite",
      "muse",
      "gemini",
      "cursor",
      "cline",
      "kimi",
      "qwen-code",
      "glm-acp-agent",
      "zai",
      "grok",
      "xai",
      "amp-acp",
      "kilo",
      "kilocode",
      "auggie",
      "devin",
      "factory-droid",
      "droid",
      "mistral-vibe",
      "junie",
      "traecli",
      "codebuddy-code",
      "qoder",
    ];
    for (const id of expected) {
      assert.ok(providerMark(id), `expected mark for "${id}"`);
    }
  });

  test("matches case-insensitively and across custom provider aliases", () => {
    assert.deepEqual(providerMark("Hermes"), PROVIDER_MARKS.hermes);
    assert.deepEqual(providerMark("hermes-local"), PROVIDER_MARKS.hermes);
    assert.deepEqual(providerMark("claude-pb1"), PROVIDER_MARKS.claude);
    assert.deepEqual(providerMark("CODEX_WORK"), PROVIDER_MARKS.codex);
    assert.deepEqual(providerMark("github-copilot-enterprise"), PROVIDER_MARKS.copilot);
    assert.deepEqual(providerMark("oh-my-pi-work"), PROVIDER_MARKS.omp);
    assert.deepEqual(providerMark("factory-droid-custom"), PROVIDER_MARKS["factory-droid"]);
    assert.deepEqual(providerMark("gemini-2.5"), PROVIDER_MARKS.gemini);
    assert.equal(providerMark("claude")?.color, "#d97757");
    assert.equal(providerMark("antigravity")?.color, "#3186ff");
    assert.equal(providerMark("gemini")?.color, "#4285f4");
    assert.equal(providerMark("hermes")?.color, null);
    assert.equal(providerMark("codex")?.color, null);
  });

  test("returns null for unknown or empty provider ids", () => {
    assert.equal(providerMark(""), null);
    assert.equal(providerMark("   "), null);
    assert.equal(providerMark("unknown-provider"), null);
    assert.equal(providerMark("custom-agent-1"), null);
  });
});

describe("ProviderMark component", () => {
  function loadMarks(uiModule: Record<string, unknown>) {
    return loadClient("client/marks.tsx", [], {
      modules: {
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (k: string) => k }) },
        "@getpaseo/plugin/client/ui": uiModule,
        "./look": { ROW: { gap: 2 }, TITLE_LINE: 18, worktreeColor: () => "#38f" },
        "./provider-icons": { providerMark },
        "./sidebar-strings": { sidebarText: {} },
      },
    });
  }

  test("renders built-in SVG mark via Icon for known providers", () => {
    const { ProviderMark } = loadMarks({ Icon: "Icon", ProviderIcon: "ProviderIcon" });
    const tree = ProviderMark({ provider: "hermes-local", hostId: "h1", p: PALETTE });
    const icons: El[] = [];
    walk(tree, (el) => {
      if (el.type === "Icon" || el.type === "ProviderIcon") icons.push(el);
    });
    assert.equal(icons.length, 1);
    assert.equal(icons[0].type, "Icon");
    assert.equal(icons[0].props.icon?.svg, PROVIDER_MARKS.hermes.svg);
    assert.equal(icons[0].props.color, PALETTE.muted);
  });

  test("delegates unknown providers to Paseo 0.20+ host ProviderIcon with hostId", () => {
    const { ProviderMark } = loadMarks({ Icon: "Icon", ProviderIcon: "ProviderIcon" });
    const tree = ProviderMark({ provider: "my-custom-plugin-agent", hostId: "host-42", p: PALETTE });
    const icons: El[] = [];
    walk(tree, (el) => {
      if (el.type === "Icon" || el.type === "ProviderIcon") icons.push(el);
    });
    assert.equal(icons.length, 1);
    assert.equal(icons[0].type, "ProviderIcon");
    assert.equal(icons[0].props.provider, "my-custom-plugin-agent");
    assert.equal(icons[0].props.hostId, "host-42");
    assert.equal(icons[0].props.size, 15);
    assert.equal(icons[0].props.color, PALETTE.muted);
  });

  test("falls back to generic Bot icon on older Paseo hosts without ProviderIcon", () => {
    const { ProviderMark } = loadMarks({ Icon: "Icon" });
    const tree = ProviderMark({ provider: "my-custom-plugin-agent", hostId: "host-42", p: PALETTE });
    const icons: El[] = [];
    walk(tree, (el) => {
      if (el.type === "Icon" || el.type === "ProviderIcon") icons.push(el);
    });
    assert.equal(icons.length, 1);
    assert.equal(icons[0].type, "Icon");
    assert.equal(icons[0].props.name, "Bot");
    assert.equal(icons[0].props.size, 14);
    assert.equal(icons[0].props.color, PALETTE.muted);
  });
});
