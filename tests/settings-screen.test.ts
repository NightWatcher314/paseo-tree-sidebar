import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as sidebarSettingsMod from "../shared/sidebar-settings.ts";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  countCustomizedSettings,
  patchSidebarSetting,
  sameSidebarSettings,
  type SidebarSettings,
} from "../shared/sidebar-settings.ts";
import { createReact, findAll, loadClient, plain, textOf } from "./helpers/client-sandbox.ts";
import { extText } from "../client/sidebar/ext-strings.ts";
import { entryTrails } from "../shared/running-items.ts";
import { rowPresentation, sessionContent } from "./helpers/session-presentation.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Expands stateless child function components (like HoverActionChips, PresetStepper, PreviewRowView). */
function expand(node: Any): Any {
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === "function") return expand(node.type(node.props ?? {}));
  if (node.props && "children" in node.props) {
    return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  }
  return node;
}

function makeHookRuntime() {
  const slots: unknown[] = [];
  const effects: Array<{ deps?: unknown[]; cb: () => void | (() => void); cleanup?: () => void }> = [];
  let idx = 0;
  let effectIdx = 0;
  let renderFn: (() => void) | null = null;

  const react = {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const i = idx++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? (initial as () => T)() : initial;
      const set = (next: T | ((prev: T) => T)) => {
        const value = typeof next === "function" ? (next as (prev: T) => T)(slots[i] as T) : next;
        if (Object.is(value, slots[i])) return;
        slots[i] = value;
        renderFn?.();
      };
      return [slots[i] as T, set];
    },
    useRef<T>(initial: T) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i] as { current: T };
    },
    useMemo<T>(factory: () => T, deps?: unknown[]) {
      const i = idx++;
      const prev = slots[i] as { value: T; deps?: unknown[] } | undefined;
      if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, k) => Object.is(d, prev.deps![k]))) {
        return prev.value;
      }
      const value = factory();
      slots[i] = { value, deps };
      return value;
    },
    useCallback<T>(fn: T, deps?: unknown[]) {
      return react.useMemo(() => fn, deps);
    },
    useEffect(cb: () => void | (() => void), deps?: unknown[]) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, k) => !Object.is(d, prev.deps![k]));
      if (changed) {
        prev?.cleanup?.();
        const cleanup = cb();
        effects[i] = { deps, cb, cleanup: typeof cleanup === "function" ? cleanup : undefined };
      }
    },
  };

  function run<T>(fn: () => T): T {
    let result!: T;
    renderFn = () => {
      idx = 0;
      effectIdx = 0;
      result = fn();
    };
    renderFn();
    return result;
  }

  function rerender<T>(fn: () => T): T {
    return run(fn);
  }

  function unmount() {
    for (const e of effects) e.cleanup?.();
  }

  return { react, run, rerender, unmount };
}

describe("settings-screen helpers", () => {
  test("host icons are stable across parses and unknown icons only fall back for their own host", () => {
    const parse = (hostIcons: Record<string, string>) => sidebarSettingsMod.sidebarSettingsSchema.parse({ hostIcons });
    const a = parse({ h1: "Laptop", h2: "Cpu", h3: "Bot", h4: "SquareTerminal" });
    const b = parse({ h2: "Cpu", h1: "Laptop", h3: "Bot", h4: "SquareTerminal" });
    assert.equal(sameSidebarSettings(a, b), true);
    assert.equal(countCustomizedSettings(a), 1);
    assert.equal(sameSidebarSettings(a, parse({ ...b.hostIcons, h1: "Cpu" })), false);
    assert.deepEqual(parse({ h1: "Laptop", h2: "unknown" }).hostIcons, { h1: "Laptop", h2: "Server" });
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, parse({})), true);
  });

  test("countCustomizedSettings and sameSidebarSettings handle defaults, scalars, and hoverActions order", () => {
    assert.equal(countCustomizedSettings(DEFAULT_SIDEBAR_SETTINGS), 0);
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, { ...DEFAULT_SIDEBAR_SETTINGS }), true);

    const reorderedHover: SidebarSettings = {
      ...DEFAULT_SIDEBAR_SETTINGS,
      hoverActions: ["archive", "rename", "level-pin"],
    };
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, reorderedHover), true);
    assert.equal(countCustomizedSettings(reorderedHover), 0);

    const edited: SidebarSettings = {
      ...DEFAULT_SIDEBAR_SETTINGS,
      rowLayout: "two-line",
      olderAfterDays: 14,
      hoverActions: ["rename", "copy-path"],
    };
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, edited), false);
    assert.equal(countCustomizedSettings(edited), 3);
  });
});

describe("useSidebarSettingsValues optimistic coalesced saving", () => {
  test("applies optimistic values immediately, queues edits across revision bumps, and coalesces debounced writes", async () => {
    const rt = makeHookRuntime();
    let remoteValues: SidebarSettings = { ...DEFAULT_SIDEBAR_SETTINGS };
    let remoteRevision = "r1";
    const saves: Array<{ values: SidebarSettings; rev: string; resolve: (ok: boolean) => void }> = [];
    const errors: string[] = [];
    const toasts: string[] = [];
    let resetCalls = 0;

    const { useSidebarSettingsValues } = loadClient<Any>("client/sidebar/use-sidebar-prefs.ts", [], {
      react: rt.react,
      modules: {
        "../../shared/sidebar-settings": sidebarSettingsMod,
        "@tanstack/react-query": { useQuery: () => ({}), useQueryClient: () => ({}) },
        "@getpaseo/plugin/client": {
          useRpc: () => async () => ({}),
          useTranslation: () => ({ t: (k: string) => k }),
          useSettings: () => ({
            status: "ready",
            values: remoteValues,
            revision: remoteRevision,
            saving: false,
            saveError: null,
            save: (values: SidebarSettings, rev: string) =>
              new Promise<boolean>((resolve) => {
                saves.push({ values, rev, resolve });
              }),
            reset: async () => {
              resetCalls += 1;
              remoteValues = { ...DEFAULT_SIDEBAR_SETTINGS };
              remoteRevision = `r_reset_${resetCalls}`;
              return true;
            },
            reload: async () => {},
          }),
        },
        "@getpaseo/plugin/client/ui": {
          useToast: () => ({
            show: (msg: string) => toasts.push(msg),
            error: (msg: string) => errors.push(msg),
          }),
        },
        "../tree/reveal": { markToggle() {} },
      },
    });

    let api = rt.run(() => useSidebarSettingsValues());
    assert.equal(api.ready, true);
    assert.equal(api.settings.olderAfterDays, 7);

    // Rapid debounced stepper taps update optimistic state immediately and issue one save.
    void api.patch("olderAfterDays", 8, { debounceMs: 20 });
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.equal(api.settings.olderAfterDays, 8);
    void api.patch("olderAfterDays", 9, { debounceMs: 20 });
    void api.patch("olderAfterDays", 10, { debounceMs: 20 });
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.equal(api.settings.olderAfterDays, 10);
    assert.equal(saves.length, 0, "debounced writes have not fired yet");

    await new Promise((r) => setTimeout(r, 35));
    assert.equal(saves.length, 1, "rapid stepper taps coalesced into one save");
    assert.equal(saves[0].rev, "r1");
    assert.equal(saves[0].values.olderAfterDays, 10);

    // Edit another setting while the first save is still in flight.
    void api.patch("showHostHeaders", true);
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.equal(api.settings.showHostHeaders, true);
    assert.equal(api.settings.olderAfterDays, 10);
    assert.equal(saves.length, 1, "second edit waits for first save and revision bump");

    // Complete first save and bump remote revision.
    remoteValues = saves[0].values;
    saves[0].resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    remoteRevision = "r2";
    api = rt.rerender(() => useSidebarSettingsValues());

    assert.equal(saves.length, 2, "queued edit flushes against new revision r2");
    assert.equal(saves[1].rev, "r2");
    assert.equal(saves[1].values.showHostHeaders, true);
    assert.equal(saves[1].values.olderAfterDays, 10);

    // Complete second save and verify rollback on a subsequent failed save.
    remoteValues = saves[1].values;
    saves[1].resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    remoteRevision = "r3";
    api = rt.rerender(() => useSidebarSettingsValues());

    const failedPromise = api.patch("boldActiveTitle", false);
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.equal(api.settings.boldActiveTitle, false, "optimistic state updates immediately");
    assert.equal(saves.length, 3);
    saves[2].resolve(false);
    assert.equal(await failedPromise, false);
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.equal(api.settings.boldActiveTitle, true, "rolls back on failed save");
    assert.deepEqual(errors, ["saveFailed"]);

    // Switching to manual after saving an order can queue behind another change.
    const both = api.patchMany({ showPinnedSection: true, nestSameProjectDispatches: false });
    assert.equal(saves.length, 4);
    assert.equal(saves[3].values.showPinnedSection, true);
    assert.equal(saves[3].values.nestSameProjectDispatches, false);
    void api.patchMany({ sortMode: "manual" }, { failureMessage: "modeFailed" });
    saves[3].resolve(false);
    assert.equal(await both, false);
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.deepEqual(errors, ["saveFailed", "modeFailed"]);
    assert.equal(api.settings.sortMode, remoteValues.sortMode);
    assert.equal(api.settings.nestSameProjectDispatches, remoteValues.nestSameProjectDispatches);

    // Reset cancels pending debounced writes and clears draft.
    void api.patch("maxVisibleSessions", 12, { debounceMs: 50 });
    assert.equal(await api.reset(), true);
    api = rt.rerender(() => useSidebarSettingsValues());
    assert.equal(api.settings.maxVisibleSessions, DEFAULT_SIDEBAR_SETTINGS.maxVisibleSessions);
    assert.deepEqual(toasts, ["resetSuccess"]);
    rt.unmount();
  });
});

describe("SidebarSettingsScreen", () => {
  const paletteStub = {
    foreground: "#fff",
    muted: "#888",
    background: "#000",
    accent: "#09f",
    accentTint: "#012",
    accentBorder: "#046",
    hover: "#111",
    pressed: "#222",
    guide: "#333",
    danger: "#f00",
    success: "#0f0",
    warning: "#fa0",
    warningTint: "#320",
    running: "#09f",
    worktrees: ["#09f"],
  };

  const ModalStub = { __tag: "Modal", Content: "ModalContent" };

  function setupScreen(initial: SidebarSettings, opts: { retitleReady?: boolean; ready?: boolean; locale?: "en" | "zh-CN" | "ko" } = {}) {
    let settings = initial;
    const patches: Array<{ key: string; value: unknown; options?: unknown }> = [];
    let resetCalls = 0;
    const { react, mount } = createReact();

    const mod = loadClient<Any>("client/sidebar/settings-screen.tsx", [], {
      react,
      modules: {
        "./ext-strings": { extText },
        "../../shared/sidebar-settings": sidebarSettingsMod,
        "react-native": { Pressable: "Pressable", Text: "Text", View: "View" },
        "@getpaseo/plugin/client": {
          useTranslation: (table: typeof extText) => ({
            t: (k: keyof typeof extText.resources.en, params?: Record<string, unknown>) =>
              opts.locale ? table.resources[opts.locale][k] : params ? `${k}:${JSON.stringify(params)}` : k,
          }),
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          Modal: ModalStub,
          SettingsAction: "SettingsAction",
          SettingsCard: "SettingsCard",
          SettingsRow: "SettingsRow",
          SettingsSection: "SettingsSection",
          SettingsSwitch: "SettingsSwitch",
          Shortcut: "Shortcut",
        },
        "../look": {
          palette: () => paletteStub,
          selectionColors: (_p: Any, style: string) => ({
            barColor: style === "accent-bar" ? "#09f" : null,
            borderColor: style === "accent-fill" ? "#046" : "transparent",
            backgroundColor: style === "neutral" ? "#222" : "#012",
          }),
        },
        "../own-host": { useOwnHost: () => "host-1" },
        "../retitle": { useRetitleAvailable: () => () => opts.retitleReady ?? false },
        "../tree/row": {
          HOVER_ICON: {
            "level-pin": "Pin",
            rename: "Pencil",
            "ai-retitle": "Sparkles",
            "copy-ref": "AtSign",
            "copy-path": "Copy",
            archive: "Archive",
          },
        },
        "./view-options": { ViewOptions: "ViewOptions" },
        "./live-preview": { LivePreview: "LivePreview" },
        "./use-sidebar-prefs": {
          useSidebarSettingsValues: () => ({
            settings,
            saving: false,
            ready: opts.ready ?? true,
            patchMany: async (values: Partial<SidebarSettings>) => {
              for (const [key, value] of Object.entries(values)) patches.push({ key, value });
              settings = { ...settings, ...values };
              return true;
            },
            patch: async (key: keyof SidebarSettings, value: Any, options?: unknown) => {
              patches.push({ key, value, options });
              settings = patchSidebarSetting(settings, key, value);
              return true;
            },
            reset: async () => {
              resetCalls += 1;
              settings = { ...DEFAULT_SIDEBAR_SETTINGS };
              return true;
            },
          }),
        },
      },
    });

    const mounted = mount(mod.SidebarSettingsScreen, { theme: { colors: {} }, layout: { compact: false } } as Any);
    return {
      mounted,
      patches,
      getResetCalls: () => resetCalls,
      setSettings: (next: SidebarSettings) => {
        settings = next;
        mounted.update({ theme: { colors: {} }, layout: { compact: false } } as Any);
      },
    };
  }

  test("groups sections cleanly, disables worktree badge in quiet layout, and hides dependent children when parent is off", () => {
    const { mounted, setSettings } = setupScreen(DEFAULT_SIDEBAR_SETTINGS);
    const sections = findAll(mounted.tree(), (el) => el.type === "SettingsSection").map((el) => el.props.title);
    assert.deepEqual(sections, [
      "settingsSectionAppearance",
      "settingsSectionSearchBar",
      "settingsSectionSections",
      "settingsSectionFolding",
      "settingsSectionRunning",
      "settingsSectionHoverActions",
      "settingsSectionReset",
    ]);

    // Default quiet layout disables worktreeBadgeMode segmented control with explanatory hint.
    const wtQuietRow = findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "worktreeBadgeMode")[0];
    assert.equal(wtQuietRow.props.hint, "worktreeBadgeModeQuietHint");
    const wtQuietExpanded = expand(wtQuietRow);
    const wtQuietRadios = findAll(wtQuietExpanded, (el) => el.type === "Pressable" && el.props.accessibilityRole === "radio");
    assert.equal(wtQuietRadios.length, 3);
    assert.equal(wtQuietRadios.every((el) => el.props.disabled === true), true);

    // Dependent children visible by default (including search bar shape & surface).
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "searchBarShape").length, 1);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "searchBarSurface").length, 1);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsSwitch" && el.props.label === "nestSameProjectDispatches").length, 1);
    for (const key of ["sortMode", "projectSortMode", "olderSessions", "showPinnedSection", "showHostHeaders"]) {
      assert.equal(findAll(mounted.tree(), el => el.props.label === key).length, 0, key + " is now in the shared panel");
    }
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "maxRunningRows").length, 1);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "olderAfterDays").length, 0);

    // Turning off parent toggles hides dependent children; switching layout enables worktreeBadgeMode.
    setSettings({
      ...DEFAULT_SIDEBAR_SETTINGS,
      rowLayout: "two-line",
      showSearchBar: false,
      showPinnedSection: false,
      showRunningItems: false,
      terminalDisplay: "chip",
      olderSessions: "off",
    });
    const wtTwoLineRow = findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "worktreeBadgeMode")[0];
    assert.equal(wtTwoLineRow.props.hint, "worktreeBadgeModeHint");
    const wtTwoLineRadios = findAll(expand(wtTwoLineRow), (el) => el.type === "Pressable" && el.props.accessibilityRole === "radio");
    assert.equal(wtTwoLineRadios.every((el) => el.props.disabled === false), true);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "searchBarShape").length, 0);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "searchBarSurface").length, 0);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsSwitch" && el.props.label === "nestSameProjectDispatches").length, 1);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "maxRunningRows").length, 0);
    assert.equal(findAll(mounted.tree(), (el) => el.type === "SettingsRow" && el.props.label === "olderAfterDays").length, 0);
  });

  test("project limits and automatic hiding save independently in each locale", () => {
    assert.equal(extText.resources.zh, extText.resources["zh-CN"]);
    for (const locale of ["en", "zh-CN", "ko"] as const) {
      const { mounted, patches } = setupScreen(DEFAULT_SIDEBAR_SETTINGS, { locale });
      const labels = extText.resources[locale];
      const toggle = findAll(mounted.tree(), el => el.type === "SettingsSwitch" &&
        el.props.label === labels.hideBackgroundOnlyProjects)[0]!;
      assert.equal(toggle.props.value, true);
      assert.ok(toggle.props.hint);
      toggle.props.onValueChange(false);
      const row = findAll(mounted.tree(), el => el.type === "SettingsRow" && el.props.label === labels.maxVisibleProjects)[0]!;
      assert.ok(row.props.hint);
      findAll(expand(row), el => el.props.accessibilityLabel === labels.maxVisibleSessionsOff)[0]!.props.onPress();
      assert.deepEqual(plain(patches), [
        { key: "hideBackgroundOnlyProjects", value: false }, { key: "maxVisibleProjects", value: 0 },
      ]);
    }
  });

  test("same-project dispatches default to nested and the switch saves only that choice", () => {
    const { mounted, patches } = setupScreen(DEFAULT_SIDEBAR_SETTINGS);
    const toggle = findAll(mounted.tree(), el => el.type === "SettingsSwitch" && el.props.label === "nestSameProjectDispatches")[0]!;
    assert.equal(toggle.props.value, true);
    toggle.props.onValueChange(false);
    assert.deepEqual(plain(patches), [{ key: "nestSameProjectDispatches", value: false }]);
    assert.equal(sidebarSettingsMod.sidebarSettingsSchema.parse({ nestSameProjectDispatches: false }).nestSameProjectDispatches, false);
  });

  test("Show open panels is localized, defaults on and saves independently of terminals", () => {
    const labels = { en: "Show open panels", "zh-CN": "显示打开的面板", ko: "열린 패널 표시" };
    const hidden = sidebarSettingsMod.sidebarSettingsSchema.parse({ showOpenPanels: false });
    assert.equal(sameSidebarSettings(hidden, DEFAULT_SIDEBAR_SETTINGS), false);
    assert.equal(sidebarSettingsMod.sidebarSettingsSchema.parse({ showOpenPanels: "invalid" }).showOpenPanels, true);
    for (const locale of ["en", "zh-CN", "ko"] as const) {
      const { mounted, patches, setSettings } = setupScreen(DEFAULT_SIDEBAR_SETTINGS, { locale });
      const control = () => findAll(mounted.tree(), el =>
        el.type === "SettingsSwitch" && el.props.label === labels[locale])[0]!.props;
      assert.equal(control().value, true);
      assert.ok(control().hint);
      assert.equal(control().hint, extText.resources[locale].showOpenPanelsHint);
      control().onValueChange(false);
      assert.deepEqual(plain(patches), [{ key: "showOpenPanels", value: false }]);
      setSettings(hidden);
      assert.equal(control().value, false);
      assert.ok(findAll(mounted.tree(), el => el.props.label === extText.resources[locale].terminalDisplay).length);
    }
  });

  test("closed child grouping defaults on and can be disabled without changing other settings", () => {
    const { mounted, patches } = setupScreen(DEFAULT_SIDEBAR_SETTINGS);
    const toggle = findAll(mounted.tree(), (el) => el.type === "SettingsSwitch" && el.props.label === "groupClosedSessions")[0];
    assert.equal(toggle.props.value, true);
    toggle.props.onValueChange(false);
    assert.deepEqual(plain(patches), [{ key: "groupClosedSessions", value: false }]);
    assert.equal(sidebarSettingsMod.sidebarSettingsSchema.parse({ groupClosedSessions: false }).groupClosedSessions, false);
    assert.equal(sidebarSettingsMod.sidebarSettingsSchema.parse({ groupClosedSessions: "invalid" }).groupClosedSessions, true);
  });

  test("SegmentedControl updates setting immediately on click, renders zero dropdowns, shows shortcut badge, and supports maxRunningRows presets", () => {
    const { mounted, patches } = setupScreen(DEFAULT_SIDEBAR_SETTINGS);
    const tree = mounted.tree();
    assert.equal(findAll(tree, (el) => el.type === "SettingsSelect").length, 0, "no dropdowns remain on settings screen");

    const searchSection = findAll(tree, (el) => el.type === "SettingsSection" && el.props.title === "settingsSectionSearchBar")[0];
    assert.equal(searchSection.props.trailing?.type, "Shortcut");
    assert.equal(searchSection.props.trailing?.props?.action, "focus-search");

    const expanded = expand(tree);
    const glassRadio = findAll(
      expanded,
      (el) => el.type === "Pressable" && el.props.accessibilityRole === "radio" && el.props.accessibilityLabel === "searchBarSurfaceGlass",
    )[0];
    assert.ok(glassRadio);
    glassRadio.props.onPress();
    assert.deepEqual(plain(patches[0]), { key: "searchBarSurface", value: "glass" });

    const neutralSelection = findAll(
      expanded,
      (el) => el.type === "Pressable" && el.props.accessibilityRole === "radio" && el.props.accessibilityLabel === "selectionNeutral",
    )[0];
    assert.ok(neutralSelection);
    neutralSelection.props.onPress();
    assert.deepEqual(plain(patches[1]), { key: "selectionStyle", value: "neutral" });

    const maxRunningRow = expand(findAll(tree, (el) => el.type === "SettingsRow" && el.props.label === "maxRunningRows")[0]);
    const preset6 = findAll(maxRunningRow, (el) => el.type === "Pressable" && el.props.accessibilityLabel === "6")[0];
    assert.ok(preset6);
    preset6.props.onPress();
    assert.deepEqual(plain(patches[2]), { key: "maxRunningRows", value: 6 });

    const smallFont = findAll(
      expanded,
      (el) => el.type === "Pressable" && el.props.accessibilityRole === "radio" && el.props.accessibilityLabel === "fontScaleSmall",
    )[0];
    assert.ok(smallFont);
    smallFont.props.onPress();
    assert.deepEqual(plain(patches[3]), { key: "fontScale", value: "small" });
  });

  test("the settings link reuses the sidebar view controls, including the opt-in activity time", () => {
    const { mounted, patches } = setupScreen(DEFAULT_SIDEBAR_SETTINGS);
    const opener = findAll(mounted.tree(), el => el.props.testID === "sidebar-settings-view")[0]!;
    assert.equal(opener.props.disabled, false);
    opener.props.onPress();
    const panel = () => findAll(mounted.tree(), el => el.type === "ViewOptions")[0]!.props;
    assert.equal(panel().page, "view");
    assert.equal(panel().settings.showSessionTime, false);
    panel().onPage("idle");
    assert.equal(panel().page, "idle");
    findAll(mounted.tree(), el => el.props.testID === "sidebar-settings-view-back")[0]!.props.onPress();
    assert.equal(panel().page, "view");
    panel().onPatch({ showSessionTime: true });
    assert.deepEqual(plain(patches), [{ key: "showSessionTime", value: true }]);
    const enabled = patchSidebarSetting(DEFAULT_SIDEBAR_SETTINGS, "showSessionTime", true);
    assert.equal(sameSidebarSettings(DEFAULT_SIDEBAR_SETTINGS, enabled), false);
    assert.equal(countCustomizedSettings(enabled), 1);
  });

  test("renders compact hover action chips, presets vs debounced stepper, reset modal confirmation, and responsive preview", () => {
    const custom: SidebarSettings = {
      ...DEFAULT_SIDEBAR_SETTINGS,
      rowLayout: "single",
      hoverActions: ["level-pin", "rename", "ai-retitle"],
    };
    const { mounted, patches, getResetCalls } = setupScreen(custom, { retitleReady: false });

    // Narrow by default (width=0) -> collapsible preview collapsed by default.
    const narrowPreview = findAll(mounted.tree(), (el) => el.type === "LivePreview")[0];
    assert.equal(narrowPreview.props.collapsible, true);
    assert.equal(narrowPreview.props.defaultExpanded, false);

    // Wide layout (>= 900) switches preview to non-collapsible sticky right column.
    const wrapper = mounted.tree();
    wrapper.props.onLayout({ nativeEvent: { layout: { width: 1024 } } });
    const widePreview = findAll(mounted.tree(), (el) => el.type === "LivePreview")[0];
    assert.equal(widePreview.props.collapsible, false);
    const renders = mounted.renders();
    wrapper.props.onLayout({ nativeEvent: { layout: { width: 930 } } });
    assert.equal(mounted.renders(), renders, "resizing within the same layout keeps the preview stable");

    // Hover action chips: 6 checkboxes + AI retitle plugin hint when unavailable.
    const expanded = expand(mounted.tree());
    const chips = findAll(expanded, (el) => el.type === "Pressable" && el.props.accessibilityRole === "checkbox");
    assert.equal(chips.length, 6);
    assert.ok(textOf(expanded).includes("hoverAiRetitleNeedsPlugin"));
    // Toggle "copy-path" chip on.
    const copyPathChip = chips.find((el) => el.props.accessibilityLabel === "hoverCopyPath")!;
    copyPathChip.props.onPress();
    assert.deepEqual(plain(patches[0]), {
      key: "hoverActions",
      value: ["level-pin", "rename", "ai-retitle", "copy-path"],
    });

    // Preset pill triggers immediate save; stepper "+" triggers debounced save.
    const preset10 = findAll(
      expanded,
      (el) => el.type === "Pressable" && el.props.accessibilityLabel === "10",
    )[0];
    preset10.props.onPress();
    assert.equal(patches[1].key, "maxVisibleSessions");
    assert.equal(patches[1].value, 10);
    assert.equal(patches[1].options, undefined);

    const incButtons = findAll(
      expanded,
      (el) => el.type === "Pressable" && el.props.accessibilityLabel === "stepperIncrease",
    );
    assert.ok(incButtons.length >= 2, "stepper buttons use localized accessibility labels");
    incButtons[0].props.onPress();
    assert.equal(patches[2].key, "maxVisibleSessions");
    assert.deepEqual(plain(patches[2].options), { debounceMs: 250 });

    // Reset requires confirmation modal before calling reset().
    assert.equal(findAll(expanded, (el) => el.type === ModalStub).length, 0);
    const resetAction = findAll(expanded, (el) => el.type === "SettingsAction")[0];
    assert.equal(resetAction.props.disabled, false);
    resetAction.props.onPress();
    assert.equal(getResetCalls(), 0, "clicking Reset opens confirmation modal instead of wiping immediately");
    const withModal = expand(mounted.tree());
    assert.equal(findAll(withModal, (el) => el.type === ModalStub).length, 1);

    const confirmBtn = findAll(
      withModal,
      (el) => el.type === "Pressable" && el.props.accessibilityLabel === "resetConfirmAction",
    )[0];
    confirmBtn.props.onPress();
    assert.equal(getResetCalls(), 1);
  });

  test("disables Reset when all settings match defaults", () => {
    const { mounted } = setupScreen(DEFAULT_SIDEBAR_SETTINGS);
    const resetAction = findAll(mounted.tree(), (el) => el.type === "SettingsAction")[0];
    assert.equal(resetAction.props.disabled, true);
    assert.equal(resetAction.props.hint, "resetDefaultsAllDefaultHint");
  });
});

describe("LivePreview parity and collapsible narrow mode", () => {
  const paletteStub = {
    foreground: "#fff",
    muted: "#888",
    background: "#000",
    accent: "#09f",
    accentTint: "#012",
    accentBorder: "#046",
    hover: "#111",
    pressed: "#222",
    guide: "#333",
    danger: "#f00",
    success: "#0f0",
    warning: "#fa0",
    warningTint: "#320",
    running: "#09f",
    worktrees: ["#09f"],
  };

  function renderPreview(settings: SidebarSettings, props: { collapsible?: boolean; defaultExpanded?: boolean } = {}) {
    const { react, mount } = createReact();
    const { LivePreview } = loadClient<Any>("client/sidebar/live-preview.tsx", [], {
      react,
      modules: {
        "../../shared/sidebar-settings": sidebarSettingsMod,
        "../../shared/running-items": { entryTrails },
        "../tree/session-content": sessionContent,
        "../tree/section-heading": loadClient("client/tree/section-heading.tsx", [], {
          modules: {
            "@getpaseo/plugin/client/ui": { Icon: "Icon" },
            "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
            "../marks": { HostMark: "HostMark", WorkspaceActivityMark: "WorkspaceActivityMark" },
            "../web": { HOST_FONT_FAMILY: "TreeSidebarInter" },
          },
        }),
        "../look": {
          selectionColors: () => ({ barColor: "#09f", borderColor: "transparent", backgroundColor: "#012" }),
        },
        "react-native": { Pressable: "Pressable", Text: "Text", View: "View" },
        "@getpaseo/plugin/client": {
          useTranslation: () => ({
            t: (k: string, params?: Record<string, unknown>) =>
              params ? `${k}:${JSON.stringify(params)}` : k,
          }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
        "./sidebar-header": {
          searchBarVisualStyle: ({ shape }: { shape: string }) => ({
            capsule: { borderRadius: shape === "pill" ? 999 : 8 },
            buttonRadius: shape === "pill" ? 999 : 6,
            chipRadius: shape === "pill" ? 999 : 6,
          }),
        },
        "../tree/row": rowPresentation,
      },
    });
    return mount(LivePreview, { settings, p: paletteStub, ...props });
  }

  test("collapses by default when collapsible=true and toggles open on press", () => {
    const mounted = renderPreview(DEFAULT_SIDEBAR_SETTINGS, { collapsible: true, defaultExpanded: false });
    assert.ok(!textOf(expand(mounted.tree())).includes("previewParent"), "collapsed preview hides sample rows");
    const toggle = findAll(mounted.tree(), (el) => el.type === "Pressable")[0];
    toggle.props.onPress();
    assert.ok(textOf(expand(mounted.tree())).includes("previewParent"), "expanded preview renders sample rows");
  });

  test("host header toggles the sample projects without hiding pins or changing their settings", () => {
    const mounted = renderPreview({ ...DEFAULT_SIDEBAR_SETTINGS, showHostHeaders: true, showPinnedSection: true });
    const header = () => findAll(expand(mounted.tree()), (el) => el.props.accessibilityLabel === "previewHost")[0]!;
    assert.equal(header().props.accessibilityRole, "button");
    assert.equal(header().props["aria-expanded"], true);
    header().props.onPress();
    assert.equal(header().props["aria-expanded"], false);
    assert.doesNotMatch(textOf(expand(mounted.tree())), /previewParent/);
    assert.match(textOf(expand(mounted.tree())), /previewPinned/);
    header().props.onPress();
    assert.match(textOf(expand(mounted.tree())), /previewParent/);
  });

  test("host labels match project size and line height, with lighter type and larger icons at every scale", () => {
    for (const fontScale of ["small", "standard", "large"] as const) {
      const settings = { ...DEFAULT_SIDEBAR_SETTINGS, showHostHeaders: true, showPinnedSection: false, fontScale };
      const g = sidebarSettingsMod.computeGeometry(settings);
      const tree = expand(renderPreview(settings).tree());
      const label = (name: string) => findAll(tree, (el) => el.type === "Text" && el.props.children === name)[0]!;
      const host = label("previewHost").props.style;
      const project = label("previewProject").props.style;
      assert.equal(project.fontSize, g.titleFontSize);
      assert.equal(project.lineHeight, g.titleLine);
      assert.equal(host.fontSize, project.fontSize);
      assert.equal(host.lineHeight, project.lineHeight);
      assert.equal(host.fontFamily, "TreeSidebarInter");
      assert.equal(host.fontWeight, "500");
      assert.equal(project.fontFamily, undefined);
      assert.equal(project.fontWeight, "600");
      const mark = findAll(tree, (el) => el.type === "HostMark")[0]!;
      assert.equal(mark.props.size, Math.max(14, Math.min(20, g.titleFontSize + 2)) + 2);
    }
  });

  test("preview shows dates on pinned workspaces and times on nested chats in each layout", () => {
    for (const rowLayout of ["quiet", "single", "two-line"] as const) {
      const sample = (showSessionTime: boolean) => textOf(expand(renderPreview({
        ...DEFAULT_SIDEBAR_SETTINGS, rowLayout, showSessionTime,
      }).tree()));
      assert.doesNotMatch(sample(false), /14:32|09:16|12\/08/);
      const on = sample(true);
      assert.match(on, /12\/08/);
      assert.match(on, /14:32/);
      assert.match(on, /09:16/);
    }
  });

  test("preview keeps closed counts in the group and only shows active counts in capsules", () => {
    const tree = expand(renderPreview({
      ...DEFAULT_SIDEBAR_SETTINGS, terminalDisplay: "rows", showRunningItems: true, maxRunningRows: 1,
    }).tree());
    const capsules = findAll(tree, (el) => el.type === "View" && el.props.style?.height === 20 && el.props.style?.borderRadius === 10);
    assert.ok(textOf(tree).includes('closedGroup:{"n":3}'));
    // Closed chats and open terminals do not inflate progress.
    assert.equal(textOf(capsules[0]), "1");
    // Its child counts one descendant plus all three tasks, including the two behind "more".
    assert.equal(textOf(capsules[1]), "4");
  });

  test("hiding the panel group in the preview keeps terminal and script rows", () => {
    const text = textOf(expand(renderPreview({
      ...DEFAULT_SIDEBAR_SETTINGS, showOpenPanels: false, terminalDisplay: "rows",
    }).tree()));
    assert.doesNotMatch(text, /panels:/);
    assert.match(text, /terminalKindScript/);
    assert.match(text, /terminalKindTerminal/);
  });

  test("ungrouped preview shows closed children as ordinary capped rows", () => {
    const preview = (maxVisibleSessions: number) => textOf(expand(renderPreview({
      ...DEFAULT_SIDEBAR_SETTINGS, groupClosedSessions: false, maxVisibleSessions,
    }).tree()));
    const capped = preview(1);
    assert.ok(!capped.includes("closedGroup"));
    assert.ok(capped.includes('previewClosedSession:{"n":1}'));
    assert.ok(!capped.includes('previewClosedSession:{"n":2}'));
    assert.ok(capped.includes('sessionsMore:{"n":2}'));
    assert.ok(preview(2).includes('previewClosedSession:{"n":3}'), "show a lone overflow row");
    assert.ok(preview(0).includes('previewClosedSession:{"n":3}'));
  });

  test("reflects showPinnedSection, maxRunningRows, maxVisibleSessions, and olderAfterDays", () => {
    const m1 = renderPreview({
      ...DEFAULT_SIDEBAR_SETTINGS,
      showPinnedSection: false,
      maxRunningRows: 1,
      maxVisibleSessions: 5,
      olderSessions: "all",
      olderAfterDays: 14,
    });
    const txt1 = textOf(expand(m1.tree()));
    assert.equal(txt1.split("previewPinned").length - 1, 1);
    // maxRunningRows=1 caps 3 sample running items into 1 visible + 2 more.
    assert.ok(txt1.includes("npm test"));
    assert.ok(!txt1.includes("tsc --watch"));
    assert.ok(txt1.includes('runningMore:{"n":2}'));
    // maxVisibleSessions=5 hides 5 of 10 with hidden unread badge.
    assert.ok(txt1.includes('sessionsMore:{"n":5}'));
    assert.ok(txt1.includes('sessionsHiddenUnread:{"n":2}'));
    // olderAfterDays=14 appears on inactive group detail.
    assert.ok(txt1.includes('olderPreviewDetail:{"n":14}'));

    const m2 = renderPreview({
      ...DEFAULT_SIDEBAR_SETTINGS,
      showPinnedSection: true,
      maxRunningRows: 3,
      maxVisibleSessions: 0,
      olderSessions: "off",
    });
    const txt2 = textOf(expand(m2.tree()));
    assert.equal(txt2.split("previewPinned").length - 1, 1);
    assert.ok(txt2.includes("tsc --watch"));
    assert.ok(!txt2.includes("runningMore"));
    assert.ok(!txt2.includes("sessionsMore"));
    assert.ok(!txt2.includes("olderPreviewDetail"));
    assert.ok(txt2.includes("searchPlaceholder"));
    assert.ok(txt2.includes('panels:{"n":2}'));
    assert.ok(txt2.indexOf("previewActive") < txt2.indexOf("panels:"));
    assert.ok(txt2.indexOf("panels:") < txt2.indexOf("closedGroup:"));

    const mTerm = renderPreview({
      ...DEFAULT_SIDEBAR_SETTINGS,
      terminalDisplay: "chip",
    });
    const txtTerm = textOf(expand(mTerm.tree()));
    assert.ok(!txtTerm.includes("panels:"));

    const m3 = renderPreview({ ...DEFAULT_SIDEBAR_SETTINGS, showSearchBar: false });
    assert.ok(!textOf(expand(m3.tree())).includes("searchPlaceholder"));
  });
});
