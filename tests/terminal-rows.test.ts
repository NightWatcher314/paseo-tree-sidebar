import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULT_SIDEBAR_SETTINGS, sameSidebarSettings, sidebarSettingsSchema } from "../shared/sidebar-settings.ts";
import { sameTerminalBucket } from "../shared/sidebar-perf.ts";
import { createReact, loadClient, stubModule } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function findElements(node: Any, predicate: (el: Any) => boolean, out: Any[] = []): Any[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props?.children !== undefined) findElements(node.props.children, predicate, out);
  return out;
}

describe("workspace terminal display setting and index tracking (Issue #9)", () => {
  test("terminalDisplay defaults to rows, accepts chip, and falls back to rows on invalid values", () => {
    assert.equal(DEFAULT_SIDEBAR_SETTINGS.terminalDisplay, "rows");
    const parsedChip = sidebarSettingsSchema.parse({ terminalDisplay: "chip" });
    assert.equal(parsedChip.terminalDisplay, "chip");
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, parsedChip), false);
    const parsedBad = sidebarSettingsSchema.parse({ terminalDisplay: "invalid-mode" });
    assert.equal(parsedBad.terminalDisplay, "rows");
  });

  test("sameTerminalBucket detects changes in non-first terminals and scripts", () => {
    const a = { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] };
    const same = { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] };
    const changedTerm = { terminals: [{ key: "t1" }, { key: "t3" }], scripts: [{ key: "s1" }] };
    const changedScript = { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s2" }] };
    assert.equal(sameTerminalBucket(a, same), true);
    assert.equal(sameTerminalBucket(a, changedTerm), false);
    assert.equal(sameTerminalBucket(a, changedScript), false);
  });

  test("terminalSignature changes when a non-first terminal or script key is replaced", () => {
    const mod = loadClient<Any>("client/terminal-index.tsx", [], {
      modules: {
        react: stubModule({ Component: class {} }),
      },
    });
    const sigA = mod.terminalSignature(
      new Map([["ws1", { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] }]]),
    );
    const sigB = mod.terminalSignature(
      new Map([["ws1", { terminals: [{ key: "t1" }, { key: "t3" }], scripts: [{ key: "s1" }] }]]),
    );
    const sigC = mod.terminalSignature(
      new Map([["ws1", { terminals: [{ key: "t1" }, { key: "t2" }], scripts: [{ key: "s1" }] }]]),
    );
    assert.equal(sigA, sigC);
    assert.notEqual(sigA, sigB);
  });

  test("TerminalRow renders terminal/script icon and title and opens the clicked terminal ref", () => {
    const opened: Any[] = [];
    const snapshots = new Map<string, { title: string; isScript: boolean; createdAt: string | null }>([
      ["term:1", { title: "zsh", isScript: false, createdAt: "2026-12-11T10:00:00Z" }],
      ["script:1", { title: "", isScript: true, createdAt: null }],
    ]);
    const { react, mount } = createReact();
    const mod = loadClient<Any>("client/tree/terminal-rows.tsx", [], {
      react,
      modules: {
        "@getpaseo/plugin/client": stubModule({
          useTerminal: (ref: { key: string }, sel: (s: Any) => Any) => {
            const snap = snapshots.get(ref.key);
            return snap ? sel(snap) : null;
          },
          useTranslation: () => ({ t: (k: string) => k }),
        }),
        "@getpaseo/plugin/client/ui": stubModule({
          Icon: "Icon",
          useToast: () => ({ show() {}, error() {} }),
          copyText: async () => {},
        }),
        "./row": { Row: "Row" },
      },
    });
    const ctx = {
      p: { muted: "#888", foreground: "#111" },
      g: { titleLine: 18, titleFontSize: 13, subFontSize: 11 },
      getView: () => ({ navigation: { openTerminal: (ref: Any) => opened.push(ref) } }),
      openContextMenu: () => {},
    };

    const termRef = { key: "term:1", id: "t1", hostId: "h1" };
    const mTerm = mount(mod.TerminalRow, { item: { ref: termRef, isScript: false }, depth: 1, ctx });
    const termRow = mTerm.tree();
    assert.equal(termRow.props.label, "zsh");
    const termIcons = findElements(termRow.props.children(false), (el) => el.type === "Icon");
    assert.equal(termIcons[0]?.props.name, "SquareTerminal");
    termRow.props.onPress();
    assert.deepEqual(opened, [termRef]);

    const scriptRef = { key: "script:1", id: "s1", hostId: "h1" };
    const mScript = mount(mod.TerminalRow, { item: { ref: scriptRef, isScript: true }, depth: 1, ctx });
    const scriptRow = mScript.tree();
    assert.equal(scriptRow.props.label, "terminalKindScript");
    const scriptIcons = findElements(scriptRow.props.children(false), (el) => el.type === "Icon");
    assert.equal(scriptIcons[0]?.props.name, "Play");
    scriptRow.props.onPress();
    assert.deepEqual(opened, [termRef, scriptRef]);
  });
});
