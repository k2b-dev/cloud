import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import { type BaseStore, GridsDbError } from "../engine/store";
import * as maintenance from "./attachment-maintenance";
import * as directory from "./bases";
import * as uploads from "./file-capabilities";
import * as limits from "./file-limits";
import { sweepBaseFiles, sweepV2Files } from "./file-sweep";
import { PlatformHost } from "./platform-store";

const now = new Date("2026-12-03T12:00:00Z");
const old = "2026-11-30T12:00:00.000Z";
const input = { olderThan: "2026-12-01T12:00:00.000Z", maxBytes: 1 };
const actor = { id: "account:fixture" };
afterEach(() => {
  mock.restore();
});
beforeEach(() => {
  spyOn(maintenance, "sweepAttachmentAreas").mockResolvedValue();
  spyOn(uploads, "sweepFileUploads").mockResolvedValue(0);
  spyOn(app.settings, "get").mockResolvedValue(64 * 1024 * 1024);
  spyOn(directory, "fileSweepStart").mockResolvedValue(undefined);
});

test("the hourly pass drains expired capability receipts in pages before visiting bases", async () => {
  const sweep = spyOn(uploads, "sweepFileUploads").mockResolvedValueOnce(1000).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  spyOn(limits, "getMaxFileSizeBytes").mockResolvedValue(1);
  spyOn(directory, "fileSweepBasePage").mockResolvedValue([]);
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
  expect(sweep.mock.calls).toEqual([[now], [now], [now]]);
  expect(heartbeats).toBe(2);
});

test("resuming an old upload refreshes inactivity without changing its publication marker", async () => {
  let at = old;
  const base = await GridsBase.create(new MemoryHost(), "resumed", { version: 1, tables: [] }, () => at);
  const block = { sha256: "a".repeat(64), n: 0, bytes: new Uint8Array([1]), maxBytes: 1 };
  await base.stageFileChunk(actor, block);
  const marker = await base.readFileUpload(block.sha256);
  at = "2026-12-02T11:59:00.000Z";
  await base.stageFileChunk({ id: "account:resuming" }, block);
  await sweepBaseFiles(
    base.store,
    { signal: new AbortController().signal, heartbeat: async () => {} },
    {
      olderThan: "2026-11-30T12:01:00.000Z",
      maxBytes: 1,
    },
  );
  expect(await base.readFileUpload(block.sha256)).toMatchObject({ uploadId: marker!.uploadId, startedAt: at });
  expect(await base.readStagedFileChunk(block.sha256, 0)).toEqual(block.bytes);
});

test("lowering the upload limit does not strand previously stored staging or published files", async () => {
  const base = await GridsBase.create(new MemoryHost(), "lowered", { version: 1, tables: [] }, () => old);
  for (const sha256 of ["b".repeat(64), "c".repeat(64)]) {
    await base.stageFileChunk(actor, { sha256, n: 0, bytes: new Uint8Array([1, 2, 3]), maxBytes: 3 });
  }
  const sha256 = "c".repeat(64);
  await base.publishFile(actor, {
    sha256,
    type: "text/plain",
    size: 3,
    chunks: 1,
    uploadId: (await base.readFileUpload(sha256))!.uploadId,
  });
  const lowered = { ...input, maxBytes: 1 };
  await sweepBaseFiles(base.store, { signal: new AbortController().signal, heartbeat: async () => {} }, lowered);
  expect(await base.store.query("SELECT sha256 FROM grids_file_uploads")).toEqual([]);
  expect(await base.store.query("SELECT sha256 FROM grids_file_chunks")).toEqual([]);
  expect(await base.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
});

test("a lower quota for new bases does not strand existing files in an older base", async () => {
  const base = await GridsBase.create(new MemoryHost(), "existing-budget", { version: 1, tables: [] }, () => old);
  const sha256 = "d".repeat(64);
  await base.stageFileChunk(actor, { sha256, n: 0, bytes: new Uint8Array([1, 2, 3]), maxBytes: 3 });
  spyOn(app.settings, "get").mockResolvedValue(2);
  spyOn(limits, "getMaxFileSizeBytes").mockResolvedValue(1);
  spyOn(directory, "fileSweepBasePage")
    .mockResolvedValueOnce([{ id: "existing-budget", object: "existing-budget" }])
    .mockResolvedValue([]);
  spyOn(PlatformHost.prototype, "open").mockResolvedValue(base.store);
  await sweepV2Files({ signal: new AbortController().signal, heartbeat: async () => {} }, now);
  expect(await base.readStagedFileChunk(sha256, 0)).toBeNull();
  expect(await base.readFileUpload(sha256)).toBeNull();
});

test("slot rotation wraps once around its anchor instead of restarting at the first base", async () => {
  spyOn(limits, "getMaxFileSizeBytes").mockResolvedValue(1);
  const anchor = spyOn(directory, "fileSweepStart").mockResolvedValue("second");
  const page = spyOn(directory, "fileSweepBasePage")
    .mockResolvedValueOnce([{ id: "third", object: "third" }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      { id: "first", object: "first" },
      { id: "second", object: "second" },
    ]);
  const base = await GridsBase.create(new MemoryHost(), "rotating", { version: 1, tables: [] }, () => old);
  const open = spyOn(PlatformHost.prototype, "open").mockResolvedValue(base.store);
  const signal = new AbortController().signal;
  await sweepV2Files({ signal, heartbeat: async () => {} }, now, new Date("2026-12-03T13:41:00Z"));
  expect(open.mock.calls.map(([id]) => id)).toEqual(["third", "first", "second"]);
  expect(page.mock.calls).toEqual([
    ["second", signal, undefined],
    ["third", signal, undefined],
    [undefined, signal, "second"],
  ]);
  expect(anchor.mock.calls[0]?.[0]).toEqual(new Date("2026-12-03T13:41:00Z"));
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

test("a legacy schema's refused collection logs its base and stable code and continues", async () => {
  spyOn(limits, "getMaxFileSizeBytes").mockResolvedValue(1);
  spyOn(directory, "fileSweepBasePage")
    .mockResolvedValueOnce([{ id: "legacy", object: "legacy:g0" }])
    .mockResolvedValue([]);
  const base = await GridsBase.create(new MemoryHost(), "legacy", { version: 1, tables: [] }, () => old);
  spyOn(PlatformHost.prototype, "open").mockResolvedValue(base.store);
  spyOn(GridsBase.prototype, "collectUnusedFiles").mockRejectedValue(
    new GridsDbError("cleanup request exceeds the storage budget", "file_collection_budget"),
  );
  const warning = spyOn(console, "warn");
  await sweepV2Files({ signal: new AbortController().signal, heartbeat: async () => {} }, now);
  expect(warning).toHaveBeenCalledWith("[grids:v2-file-sweep]", expect.stringContaining("cleanup failed"), {
    baseId: "legacy",
    code: "file_collection_budget",
    error: "cleanup request exceeds the storage budget",
  });
  expect(warning).toHaveBeenCalledTimes(1);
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
