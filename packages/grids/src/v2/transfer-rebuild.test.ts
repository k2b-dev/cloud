import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { bootstrap } from "../engine/ddl";
import type { BaseSchema } from "../engine/model";
import { rebuildTransferFile } from "./transfer-rebuild";
import { withTransferFiles } from "./transfer-scratch";

const schema: BaseSchema = {
  version: 1,
  tables: [{ name: "entry", label: "Entries", fields: [{ name: "body", type: "text" }], rules: {} }],
};
function fixture(bytes = 512) {
  const source = new Database(":memory:");
  try {
    for (const statement of bootstrap(schema))
      if (!statement.sql.startsWith("CREATE TRIGGER")) source.run(statement.sql, statement.params ?? []);
    source.run("INSERT INTO entry(created_at,created_by,updated_at,updated_by,body) VALUES(?,?,?,?,?)", [
      "2026-11-29T12:00:00Z",
      "account:fixture",
      "2026-11-29T12:00:00Z",
      "account:fixture",
      "x".repeat(bytes),
    ]);
    return source.serialize();
  } finally {
    source.close();
  }
}

test("worker cancellation leaves the main thread responsive and a later rebuild succeeds", async () => {
  const before = process.env.APP_DIR;
  process.env.APP_DIR = resolve(import.meta.dir, "../..");
  try {
    const stop = new AbortController();
    let inputPath = "";
    let outputPath = "";
    await expect(
      withTransferFiles(async ({ input, output }) => {
        inputPath = input;
        outputPath = output;
        await Bun.write(input, fixture(32 * 1024 ** 2));
        expect((await stat(input)).mode & 0o777).toBe(0o600);
        const running = rebuildTransferFile(input, output, 64 * 1024 ** 2, stop.signal);
        await Bun.sleep(1);
        stop.abort(new Error("cancel-rebuild"));
        await running;
      }),
    ).rejects.toThrow("cancel-rebuild");
    for (const path of [inputPath, outputPath])
      for (const suffix of ["", "-journal", "-wal", "-shm"]) expect(await Bun.file(path + suffix).exists()).toBe(false);
    await withTransferFiles(async ({ input, output }) => {
      await Bun.write(input, fixture());
      await rebuildTransferFile(input, output, 1024 ** 2, new AbortController().signal);
      expect((await stat(output)).mode & 0o777).toBe(0o600);
      const rebuilt = new Database(output, { readonly: true });
      try {
        expect(rebuilt.query("SELECT length(body) AS n FROM entry").get()).toEqual({ n: 512 });
      } finally {
        rebuilt.close();
      }
    });
  } finally {
    if (before === undefined) delete process.env.APP_DIR;
    else process.env.APP_DIR = before;
  }
});

test("the production worker bundle rebuilds without the source tree", async () => {
  const bundle = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../assets/transfer-rebuild.worker.js")], target: "bun" });
  expect(bundle.success).toBe(true);
  const artifact = bundle.outputs[0];
  if (!artifact) throw new Error("Missing worker bundle");
  const path = join(tmpdir(), `grids-transfer-worker-${process.pid}.js`);
  await Bun.write(path, artifact);
  const worker = new Worker(path);
  const signal = AbortSignal.timeout(10_000);
  try {
    await withTransferFiles(async ({ input, output }) => {
      await Bun.write(input, fixture());
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = (event: MessageEvent<unknown>) => {
          signal.removeEventListener("abort", abort);
          const result = z.object({ ok: z.literal(true) }).safeParse(event.data);
          if (result.success) resolve();
          else reject(new Error(JSON.stringify(event.data)));
        };
        worker.onerror = (event) => {
          signal.removeEventListener("abort", abort);
          reject(new Error(event.message));
        };
        worker.postMessage({ input, output, maxBytes: 1024 ** 2 });
      });
      const rebuilt = new Database(output, { readonly: true });
      try {
        expect(rebuilt.query("SELECT count(*) AS n FROM entry").get()).toEqual({ n: 1 });
      } finally {
        rebuilt.close();
      }
    });
  } finally {
    await worker.terminate();
    await unlink(path);
  }
});
