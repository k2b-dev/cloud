import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as appServer from "@k2b/cloud/server";
import { bootstrap } from "../engine/ddl";
import type { BaseSchema } from "../engine/model";
import { rebuildTransferFile, TransferRebuildError } from "./transfer-rebuild";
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

test("subprocess cancellation leaves the main thread responsive and a later rebuild succeeds", async () => {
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
      expect(await rebuildTransferFile(input, output, 1024 ** 2, new AbortController().signal)).toEqual({
        tables: 1,
        records: 1,
        searchRecords: 0,
      });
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

test("the production subprocess bundle rebuilds without the source tree", async () => {
  const bundle = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../assets/transfer-rebuild.worker.js")], target: "bun" });
  expect(bundle.success).toBe(true);
  const artifact = bundle.outputs[0];
  if (!artifact) throw new Error("Missing worker bundle");
  const path = join(tmpdir(), `grids-transfer-worker-${process.pid}.js`);
  await Bun.write(path, artifact);
  const asset = spyOn(appServer, "appAssetPath").mockReturnValue(path);
  try {
    await withTransferFiles(async ({ input, output }) => {
      await Bun.write(input, fixture());
      expect(await rebuildTransferFile(input, output, 1024 ** 2, AbortSignal.timeout(10_000))).toEqual({
        tables: 1,
        records: 1,
        searchRecords: 0,
      });
      const rebuilt = new Database(output, { readonly: true });
      try {
        expect(rebuilt.query("SELECT count(*) AS n FROM entry").get()).toEqual({ n: 1 });
      } finally {
        rebuilt.close();
      }
    });
  } finally {
    asset.mockRestore();
    await unlink(path);
  }
});

for (const cause of ["cancel", "timeout"] as const)
  test(`${cause} during one long SQLite statement returns only after the subprocess exits`, async () => {
    await withTransferFiles(async ({ input, output }) => {
      const entry = `${input}.js`;
      await Bun.write(
        entry,
        [
          'import { Database } from "bun:sqlite";',
          'import { writeFileSync } from "node:fs";',
          "const { output } = JSON.parse(process.argv[2]);",
          'const db = new Database(":memory:");',
          'db.function("started", () => { writeFileSync(output, String(process.pid)); return 0; });',
          'db.query("WITH RECURSIVE n(i) AS (VALUES(started()) UNION ALL SELECT i+1 FROM n WHERE i<1000000000) SELECT sum(i) FROM n").get();',
          'writeFileSync(output, "finished");',
        ].join("\n"),
      );
      const asset = spyOn(appServer, "appAssetPath").mockReturnValue(entry);
      const stop = new AbortController();
      const deadline = new AbortController();
      // Leave ten seconds of this test's budget for killing/reaping the child and cleaning its files.
      const started = AbortSignal.timeout(20_000);
      const timeout = cause === "timeout" ? spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal) : undefined;
      const running = rebuildTransferFile(input, output, 1024 ** 2, stop.signal);
      try {
        while (!(await Bun.file(output).exists())) {
          started.throwIfAborted();
          await Bun.sleep(20);
        }
        expect(await Bun.file(output).exists()).toBe(true);
        const pid = Number(await Bun.file(output).text());
        expect(Number.isInteger(pid) && pid > 0 && pid !== process.pid).toBe(true);
        if (cause === "cancel") {
          stop.abort(new Error("cancel-statement"));
          await expect(running).rejects.toThrow("cancel-statement");
        } else {
          deadline.abort();
          const error: unknown = await running.catch((error: unknown) => error);
          expect(error).toBeInstanceOf(TransferRebuildError);
          if (!(error instanceof TransferRebuildError)) throw error;
          expect(error.code).toBe("rebuild_timeout");
          expect(error.diagnostics.signalCode).toBe("SIGKILL");
        }
        expect(() => process.kill(pid, 0)).toThrow();
        expect(await Bun.file(output).text()).toBe(String(pid));
      } finally {
        stop.abort();
        await running.catch(() => undefined);
        asset.mockRestore();
        timeout?.mockRestore();
        await unlink(entry);
      }
    });
  }, 30_000);

for (const failure of ["crash", "killed", "protocol"] as const)
  test(`a rebuild ${failure} reports process diagnostics and bounds stderr to its final 4 KiB`, async () => {
    await withTransferFiles(async ({ input, output }) => {
      const entry = `${input}.js`;
      await Bun.write(
        entry,
        [
          'await Bun.write(Bun.stderr, "HEAD" + "x".repeat(100000) + "TAIL");',
          failure === "crash"
            ? "process.exit(27);"
            : failure === "killed"
              ? 'process.kill(process.pid, "SIGKILL");'
              : 'console.log("malformed result");',
        ].join("\n"),
      );
      const asset = spyOn(appServer, "appAssetPath").mockReturnValue(entry);
      try {
        const error: unknown = await rebuildTransferFile(input, output, 1024 ** 2, new AbortController().signal).catch(
          (error: unknown) => error,
        );
        expect(error).toBeInstanceOf(TransferRebuildError);
        if (!(error instanceof TransferRebuildError)) throw error;
        expect(error.code).toBe("rebuild_killed");
        expect(error.diagnostics.stderr).toBe("x".repeat(4092) + "TAIL");
        if (failure === "killed") expect(error.diagnostics.signalCode).toBe("SIGKILL");
        else expect(error.diagnostics).toMatchObject({ exitCode: failure === "crash" ? 27 : 0, signalCode: null });
      } finally {
        asset.mockRestore();
        await unlink(entry);
      }
    });
  });
