import { lstat, open, opendir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logger } from "@k2b/cloud/services";
import { GridsDbError } from "../engine/store";

const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000;
const STALE_MS = 10 * 60_000;
const log = logger("grids:v2-transfers");

/** Private scratch files contain no durable state; a retry always starts from the Postgres chunks. */
export async function withTransferFiles<T>(run: (paths: { input: string; output: string }) => Promise<T>): Promise<T> {
  const stem = join(tmpdir(), `grids-transfer-${crypto.randomUUID()}`);
  const paths = { input: `${stem}-input.sqlite`, output: `${stem}-output.sqlite` };
  let owned = false;
  try {
    const handle = await open(paths.input, "wx", 0o600);
    owned = true;
    await handle.close();
    // The engine creates output exclusively with mode 0600; it must not exist before rebuilding.
    return await run(paths);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOSPC" || error.code === "EDQUOT"))
      throw new GridsDbError("Transfer scratch storage is full. Free space and retry.", "unavailable");
    throw error;
  } finally {
    const failures: unknown[] = [];
    if (owned)
      for (const path of Object.values(paths))
        for (const suffix of ["", "-journal", "-wal", "-shm"])
          await unlink(path + suffix).catch((error: unknown) => {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) failures.push(error);
          });
    if (failures.length)
      log.warn("Transfer scratch cleanup failed; the sweep retries after the next process start", {
        errors: failures.map((error) => (error instanceof Error ? error.message : String(error))),
      });
  }
}

/** Per-pass budget: inspect at most 1,000 entries and remove at most 100 files within two seconds. */
export async function sweepTransferFiles(): Promise<void> {
  const uid = process.getuid?.();
  if (uid === undefined) return;
  const deadline = Date.now() + 2000;
  const staleBefore = Date.now() - STALE_MS;
  let scanned = 0;
  let removed = 0;
  for await (const entry of await opendir(tmpdir())) {
    if (++scanned > 1000 || removed >= 100 || Date.now() >= deadline) break;
    if (!entry.name.startsWith("grids-transfer-") || !entry.isFile()) continue;
    const path = join(tmpdir(), entry.name);
    try {
      const file = await lstat(path);
      if (!file.isFile() || file.uid !== uid || (file.mode & 0o777) !== 0o600) continue;
      // PID 1 is reused after container restart. Age exceeds the rebuild deadline and also
      // protects fresh scratch belonging to another replica on a shared temporary volume.
      // Failed cleanup of this process's files becomes eligible after the next process start.
      if (file.mtimeMs >= PROCESS_STARTED_AT || file.mtimeMs > staleBefore) continue;
      await unlink(path);
      removed++;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
}
