import { rename, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const RETRY_DELAYS_MS = [25, 50, 100, 200, 400];

// On Windows an open handle can temporarily prevent replacing an existing file.
export async function replaceStateFile(tempPath: string, filePath: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tempPath, filePath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const wait = RETRY_DELAYS_MS[attempt];
      if (process.platform !== "win32" || wait === undefined || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) {
        await rm(tempPath, { force: true }).catch(() => {});
        throw error;
      }
      await delay(wait);
    }
  }
}
