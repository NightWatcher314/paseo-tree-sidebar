# Tree Sidebar — Repository Guide

## Architecture & Performance Rules

Before modifying `client/` state, hooks, or tree rendering, read [docs/architecture-performance.md](docs/architecture-performance.md).

Key non-negotiable invariants:
- Stabilize Paseo host objects (`useSettings`, `theme.colors`) by value before feeding `useMemo` or `Ctx`.
- Keep `Ctx` cold: per-key reactive state (collapse, pins, status, caps, selection, drag, worktrees, terminals) belongs in `KeyedStore` (`client/keyed-store.ts`), and event handlers belong behind stable ref-backed `useCallback`s.
- Keep background polling and high-frequency streams (`WorktreeBridge`, `RetitleBridge`, `TerminalIndexWatcher`, ref-backed `useProviderSubagents`) out of `NestedSidebar` React state so hidden mobile drawers do not churn the JS thread.
- Keep all expandable lists capped via `capSessionNodes` (including `Inactive`), keep `useReveal` within `MAX_CONCURRENT_REVEALS`, keep `StatusRing` interpolation shared, and disable desktop drag/hover/60fps `onScroll` when `compact === true`.
- Runtime files (`client/`, `server/`, `shared/`, `index.*`) may only import Paseo host modules, relative paths, and Node built-ins (enforced by `tests/runtime-imports.test.ts`).

## Verification

```bash
npm run typecheck
npm run typecheck:tests
npm test
```
