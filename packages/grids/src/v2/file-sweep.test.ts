import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import type { BaseStore } from "../engine/store";
import * as limits from "../service/file-limits";
import * as directory from "./bases";
import { sweepBaseFiles, sweepV2Files } from "./file-sweep";
import { PlatformHost } from "./platform-store";

const now = new Date("2026-12-03T12:00:00Z");
const old = "2026-11-30T12:00:00.000Z";
const input = { olderThan: "2026-12-01T12:00:00.000Z", maxBytes: 1 };
const actor = { id: "account:fixture" };
afterEach(() => {
  mock.restore();
});

test("short byte-limited staging turns continue until empty, and collection follows its cursor", async () => {
  const base = await GridsBase.create(new MemoryHost(), "sweep", { version: 1, tables: [] }, () => old);
  for (let n = 1; n <= 3; n++) {
    await base.stageFileChunk(actor, { sha256: n.toString(16).padStart(64, "0"), n: 0, bytes: new Uint8Array([n]), maxBytes: 1 });
  }
  // Two unused headers exceed one turn's byte budget as well.
  for (let n = 4; n <= 5; n++) {
    const sha256 = n.toString(16).padStart(64, "0");
    await base.stageFileChunk(actor, { sha256, n: 0, bytes: new Uint8Array([n]), maxBytes: 1 });
    await base.publishFile(actor, {
      sha256,
      type: "text/plain",
      size: 1,
      chunks: 1,
      uploadId: (await base.readFileUpload(sha256))!.uploadId,
    });
  }
  let heartbeats = 0;
  await sweepBaseFiles(
    base.store,
    {
      signal: new AbortController().signal,
      heartbeat: async () => {
        heartbeats++;
      },
    },
    input,
  );
  expect(await base.store.query("SELECT sha256 FROM grids_file_uploads")).toEqual([]);
  expect(await base.store.query("SELECT sha256 FROM grids_file_chunks")).toEqual([]);
  expect(await base.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
  expect(heartbeats).toBe(6); // three staging deletions, empty staging, two header pages
});

test("a failed base does not block later pages; stores are opened and swept serially", async () => {
  spyOn(limits, "getMaxFileSizeBytes").mockResolvedValue(1);
  const page = spyOn(directory, "fileSweepBasePage")
    .mockResolvedValueOnce([
      { id: "broken", object: "retired" },
      { id: "second", object: "generation-2" },
    ])
    .mockResolvedValueOnce([{ id: "third", object: "generation-3" }])
    .mockResolvedValueOnce([]);
  const base = await GridsBase.create(new MemoryHost(), "good", { version: 1, tables: [] }, () => old);
  const opened: string[] = [];
  let active = 0;
  let peak = 0;
  const open = spyOn(PlatformHost.prototype, "open").mockImplementation(async (id) => {
    opened.push(id);
    if (id === "retired") throw new Error("a restored generation");
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return base.store;
  });
  let heartbeats = 0;
  await sweepV2Files(
    {
      signal: new AbortController().signal,
      heartbeat: async () => {
        heartbeats++;
      },
    },
    now,
  );
  expect(opened).toEqual(["retired", "generation-2", "generation-3"]);
  expect(page.mock.calls.map(([after]) => after)).toEqual([undefined, "second", "third"]);
  expect(open).toHaveBeenCalledTimes(3);
  expect(peak).toBe(1);
  expect(heartbeats).toBe(7);
});

test("cancellation between turns stops collection and never opens the next base", async () => {
  spyOn(limits, "getMaxFileSizeBytes").mockResolvedValue(1);
  spyOn(directory, "fileSweepBasePage").mockResolvedValue([
    { id: "one", object: "one" },
    { id: "two", object: "two" },
  ]);
  const base = await GridsBase.create(new MemoryHost(), "cancel", { version: 1, tables: [] }, () => old);
  const calls: string[] = [];
  const store: BaseStore = {
    name: base.store.name,
    query: (sql, params) => base.store.query(sql, params),
    exportFile: () => base.store.exportFile(),
    duplicate: (id) => base.store.duplicate(id),
    transaction: (statements) => {
      calls.push(statements.map((s) => s.sql).join(" "));
      return base.store.transaction(statements);
    },
  };
  const open = spyOn(PlatformHost.prototype, "open").mockResolvedValue(store);
  const controller = new AbortController();
  await expect(
    sweepV2Files(
      {
        signal: controller.signal,
        heartbeat: async () => {
          controller.abort();
        },
      },
      now,
    ),
  ).rejects.toThrow();
  expect(open).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("grids_file_uploads u WHERE u.started_at <");
});
