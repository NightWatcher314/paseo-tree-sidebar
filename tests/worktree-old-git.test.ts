// Git before 2.36 has no worktree list -z. Simulate its exit code and exercise the real newline listing.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearWorktreeCache, getWorktreeInfo, type WorktreeInfo } from "../server/core/worktree.ts";

import { mockGit } from "./helpers/mock-git.ts";
const savedEnv = { ...process.env };
const fixtureEnv: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
fixtureEnv.GIT_CONFIG_NOSYSTEM = "1";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Atrium Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd, env: fixtureEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
type GitInfo = Extract<WorktreeInfo, { kind: "git" }>;
function asGit(info: WorktreeInfo): GitInfo {
  assert.equal(info.kind, "git", `expected a git worktree, got ${JSON.stringify(info)}`);
  return info as GitInfo;
}

let root: string;
let unsupportedExit: number;
let main: string;
let linked: string;
let detached: string;
let prunable: string;

let restoreGit: () => void;
const observed: string[] = [];
const listCalls = () => observed.filter((call) => call.includes("worktree list"));
const triedZ = (call: string) => call.endsWith(" --porcelain -z");

before(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "tree-sidebar-old-git-")));
  fixtureEnv.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  writeFileSync(fixtureEnv.GIT_CONFIG_GLOBAL, "");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = fixtureEnv.GIT_CONFIG_GLOBAL;
  restoreGit = mockGit((args) => {
    observed.push(args.join(" "));
    if (args.includes("worktree") && args.includes("list") && args.at(-1) === "-z") {
      return { code: unsupportedExit, stderr: "error: unknown switch z\n" };
    }
  });

  main = join(root, "메인 저장소 repo");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "README.md"), "fixture\n");
  git(main, "add", "README.md");
  git(main, "commit", "-q", "-m", "initial");
  linked = join(root, "연결 워크트리 x");
  detached = join(root, "detached tree");
  prunable = join(root, "gone tree");
  git(main, "worktree", "add", "-q", "-b", "feat/x", linked);
  git(main, "worktree", "add", "-q", "--detach", detached);
  git(main, "worktree", "add", "-q", "-b", "feat/gone", prunable);
  rmSync(prunable, { recursive: true, force: true });
});

after(() => {
  clearWorktreeCache();
  restoreGit();
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  clearWorktreeCache();
  observed.length = 0;
  unsupportedExit = 129;
});

describe("git without worktree list -z", () => {
  test("the main worktree resolves through the newline fallback, in a Korean path with spaces", async () => {
    const info = asGit(await getWorktreeInfo(main));
    assert.equal(info.isMain, true);
    assert.equal(info.branch, "main");
    assert.equal(info.detached, false);
    assert.equal(info.worktreePath, realpathSync.native(main));
    assert.equal(info.mainWorktreePath, realpathSync.native(main));
    assert.equal(listCalls().filter(triedZ).length, 1, "tried -z once");
    assert.equal(listCalls().filter((c) => !triedZ(c)).length, 1, "then the plain porcelain listing once");
  });

  test("a linked worktree reports its branch and points at the main worktree", async () => {
    const info = asGit(await getWorktreeInfo(linked));
    assert.equal(info.isMain, false);
    assert.equal(info.branch, "feat/x");
    assert.equal(info.detached, false);
    assert.equal(info.worktreePath, realpathSync.native(linked));
    assert.equal(info.mainWorktreePath, realpathSync.native(main));
  });

  test("a detached worktree has no branch and detached true", async () => {
    const info = asGit(await getWorktreeInfo(detached));
    assert.equal(info.isMain, false);
    assert.equal(info.branch, null);
    assert.equal(info.detached, true);
    assert.match(info.head ?? "", /^[0-9a-f]{7}$/);
  });

  test("a prunable worktree (directory deleted) does not break the other entries", async () => {
    assert.equal(existsSync(prunable), false);
    assert.equal(asGit(await getWorktreeInfo(main)).branch, "main");
    clearWorktreeCache();
    assert.equal(asGit(await getWorktreeInfo(linked)).branch, "feat/x");
    clearWorktreeCache();
    assert.equal(asGit(await getWorktreeInfo(detached)).detached, true);
    assert.deepEqual(await getWorktreeInfo(prunable), { kind: "none" });
  });

  test("control: -z failing with exit 1 is not retried without it, and the result is none", async () => {
    unsupportedExit = 1;
    assert.deepEqual(await getWorktreeInfo(main), { kind: "none" });
    assert.equal(listCalls().length, 1, `worktree list ran again: ${JSON.stringify(listCalls())}`);
    assert.ok(triedZ(listCalls()[0]));
  });
});
