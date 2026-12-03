import { open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  } finally {
    const failures: unknown[] = [];
    if (owned)
      for (const path of Object.values(paths))
        for (const suffix of ["", "-journal", "-wal", "-shm"])
          await unlink(path + suffix).catch((error: unknown) => {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) failures.push(error);
          });
    if (failures.length) throw new AggregateError(failures, "Transfer scratch cleanup failed");
  }
}
