# Tree Sidebar — Repository Guide

[Current behavior](OVERVIEW.md) · [中文说明](OVERVIEW.zh-CN.md) · [Design principles](docs/principles.md)

## Design rules

Before changing what a row shows, how it is counted or where it is placed, read [docs/principles.md](docs/principles.md). A change that conflicts with a principle needs the owner's confirmation first.

## Architecture & Performance Rules

Before modifying `client/` state, hooks, or tree rendering, read [docs/architecture-performance.md](docs/architecture-performance.md).

Key non-negotiable invariants:
- Stabilize Paseo host objects (`useSettings`, `theme.colors`) by value before feeding `useMemo` or `Ctx`, and never pass raw `view` props to memoized sections.
- Keep `Ctx` cold: per-key reactive state (collapse, pins, status, caps, selection, drag, worktrees, terminals) belongs in `KeyedStore` (`client/keyed-store.ts`), and event handlers belong behind stable ref-backed `useCallback`s.
- Keep background polling, high-frequency streams, and host lookups (`WorktreeBridge`, `RetitleBridge`, `TerminalIndexWatcher`, ref-backed `useProviderSubagents`, top-level `useOwnHost`) out of `NestedSidebar` React state and out of per-row hooks; never fire per-row `providerSubagents.list()` RPCs on mount.
- Keep all expandable lists capped via `capSessionNodes` (including `Inactive`), lazy-mount all modals and empty sections, keep `useReveal` within `MAX_CONCURRENT_REVEALS`, keep `StatusRing` interpolation shared, disable desktop drag/hover/60fps `onScroll` when `compact === true`, and keep row clicks paint-first (`createRowNavigationController`, `shouldCommitSelectionState`, deferred `activePath`, and drag measurement deferred to `onPanResponderGrant`).
- Runtime files (`client/`, `server/`, `shared/`, `index.*`) may only import Paseo host modules, relative paths, and Node built-ins (enforced by `tests/runtime-imports.test.ts`).
- When cutting a release, follow `RELEASING.md` and always update `CHANGELOG.md`, `package.json`, and `package-lock.json`.

## Verification

```bash
npm run typecheck
npm run typecheck:tests
npm test
```
