// Path of the paseo CLI on the daemon machine.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { failure, run } from "./exec.ts";

export async function resolvePaseoCommand(): Promise<string> {
  if (process.env.PASEO_BIN) return process.env.PASEO_BIN;
  if (process.platform === "win32") {
    const result = await run("where.exe", ["paseo"], { timeoutMs: 3_000 });
    if (!failure(result)) {
      const command = result.stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => /\.(exe|com|cmd|bat)$/i.test(line));
      if (command) return command;
    }
    const npmShim = process.env.APPDATA && join(process.env.APPDATA, "npm", "paseo.cmd");
    return npmShim && existsSync(npmShim) ? npmShim : "paseo.cmd";
  }
  const result = await run("which", ["paseo"], { timeoutMs: 3_000 });
  return (!failure(result) && result.stdout.trim()) || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
}

/** Select the daemon that launched this plugin when Paseo supplies its home. */
export function paseoHomeArgs(): string[] {
  const home = process.env.PASEO_HOME;
  return home ? ["--home", home] : [];
}
