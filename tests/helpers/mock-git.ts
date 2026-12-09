import childProcess, { ChildProcess, type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock } from "node:test";

type GitReply = { code: number; stderr: string } | "hang";

// Observe the actual argv and delegate to Git unless the fixture needs a specific exit or timeout.
export function mockGit(reply: (args: readonly string[], env: NodeJS.ProcessEnv) => GitReply | undefined): () => void {
  const spawn = childProcess.spawn;
  const intercepted = mock.method(childProcess, "spawn", (command: string, args: readonly string[], options: SpawnOptions) => {
    const response = command === "git" ? reply(args, options.env ?? process.env) : undefined;
    if (response === undefined) return spawn(command, args, options);
    if (response === "hang") return spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], options);
    const child = new ChildProcess();
    const stderr = new PassThrough();
    child.stderr = stderr;
    queueMicrotask(() => {
      stderr.end(response.stderr);
      child.emit("exit", response.code, null);
      child.emit("close", response.code, null);
    });
    return child;
  });
  syncBuiltinESMExports();
  return () => {
    intercepted.mock.restore();
    syncBuiltinESMExports();
  };
}
