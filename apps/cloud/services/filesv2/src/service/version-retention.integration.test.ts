import { afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { settings } from "@k2b/cloud/services";
import { ensureConcurrentIndexes } from "@k2b/cloud/services/concurrent-index";
import { logger } from "@k2b/cloud/services/logging";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate as migrateAudit } from "../../../core/src/migrate/core/audit";
import { testActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { ConfigurationInputSchema, DEFAULT_VERSION_RETENTION, type VersionRetention } from "../contracts";
import { migrateS3Store } from "../data/s3-store-migration";
import * as maintenance from "../maintenance-schedule";
import { readConfiguration, resetConfiguration, writeConfiguration } from "./configuration";
import { sweepObjectDeletions } from "./s3-objects";
import { S3_ROOT, S3RootClient } from "./s3-root";
import { lockVersionNumbers, readVersionNumbers, VERSIONS_KEY } from "./version-numbers";
import { pruneAfterVersion, sweepVersions, VERSION_INDEXES } from "./version-retention";

const CONFIGURATION_KEY = "filesv2.configuration";
const call = testCall(testActor);
const signal = new AbortController().signal;
const LOWEST: VersionRetention = { last: 1, days: 0, weeks: 0, months: 0 };
const until = async (probe: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await probe()) return;
    await Bun.sleep(25);
  }
  throw new Error("The expected state did not come.");
};
/** Whether some transaction of this database waits for a lock. */
const someoneWaits = async () =>
  (await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`).length > 0;

const suite = suiteFor("database", "valkey");
suite("Files version numbers and their maintenance", () => {
  // Registered before the settings hooks, which need the table.
  beforeAll(async () => {
    await assertPrivateDatabase();
    await migrateAudit();
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS filesv2`.simple();
    await migrateS3Store();
  });
  useTestSettings({ "storage.deleted_object_retention_days": 30 });
  beforeEach(async () => {
    spyOn(maintenance, "requestHomeReconciliation").mockResolvedValue();
    await sql`DELETE FROM filesv2.s3_entries`;
    await sql`DELETE FROM filesv2.s3_object_deletions`;
    await sql`DELETE FROM filesv2.version_checks`;
    await sql`DELETE FROM audit.events`.simple();
    await sql`DELETE FROM settings.entries WHERE key LIKE 'filesv2.%'`;
    await sql`UPDATE filesv2.version_pass SET pending = false, after_id = NULL`;
  });
  afterEach(() => mock.restore());

  const configuration = async () => {
    const { token: _token, tokenConfigured: _configured, unreadable: _unreadable, ...input } = await readConfiguration();
    return { ...input, token: "test-token" };
  };
  const save = async (versions?: VersionRetention | null) => writeConfiguration({ ...(await configuration()), versions }, call);
  /** A file with one version a day at noon, the newest on 1 December 2026; `pinned` names versions by their age in days. */
  const file = async (path: string, versions: number, options: { pinned?: number[]; root?: string } = {}) => {
    const id = crypto.randomUUID();
    const current = crypto.randomUUID();
    await sql`INSERT INTO filesv2.s3_entries (id, root, path, parent, directory, size, revision_id)
      VALUES (${id}, ${options.root ?? S3_ROOT}, ${path}, ${path.split("/").slice(0, -1).join("/")}, false, 1, ${current})`;
    await sql`INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size) VALUES (${current}, ${id}, ${`now/${path}`}, 1)`;
    await sql`INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, retired_at, pinned)
      SELECT gen_random_uuid(), ${id}, ${`${path}/`} || age, 1, timestamptz '2026-12-01T12:00:00Z' - make_interval(days => age),
        age = ANY(${sql.array((options.pinned ?? []).map(String), "text")}::int[])
      FROM generate_series(0, ${versions - 1}) AS age`;
    return id;
  };
  /** The ages of the versions a file still has, by the object each one names. */
  const ages = async (id: string) =>
    (
      await sql<{ object_key: string }[]>`
        SELECT object_key FROM filesv2.s3_revisions WHERE entry_id = ${id} AND retired_at IS NOT NULL ORDER BY retired_at DESC`
    ).map((row) => Number(row.object_key.split("/").at(-1)));
  const checks = async () => [
    ...(await sql<{ entry_id: string; attempts: number; last_error: string | null; minutes: number }[]>`
      SELECT entry_id, attempts, last_error, round(extract(epoch FROM due_at - now()) / 60)::int AS minutes FROM filesv2.version_checks`),
  ];
  const dueNow = () => sql`UPDATE filesv2.version_checks SET due_at = now()`;
  const queued = async () =>
    (await sql<{ object_key: string }[]>`SELECT object_key FROM filesv2.s3_object_deletions`).map((row) => row.object_key).sort();

  test("a change reaches every file in the bucket: archived, in the trash and of another storage; pins stay and do not count", async () => {
    const files = [
      await file("users/ada/report.txt", 5),
      await file("archive/groups/old-team/plan.txt", 5),
      await file("users/ada/.filesv2-trash/1/gone.txt", 5),
      await file("machines/backup/dump.txt", 5, { root: "s3:other" }),
    ];
    const pinned = await file("users/ada/pinned.txt", 6, { pinned: [0, 3] });
    const fits = await file("users/ada/new.txt", 2);
    await save({ last: 2, days: 0, weeks: 0, months: 0 });
    expect(await sweepVersions({ signal })).toEqual({ state: "idle", steps: 1, removed: 14, failed: 0 });
    for (const id of files) expect(await ages(id)).toEqual([0, 1]);
    // The two newest without a pin, and both pins.
    expect(await ages(pinned)).toEqual([0, 1, 2, 3]);
    expect(await ages(fits)).toEqual([0, 1]);
    expect(await checks()).toEqual([]);
    // Nothing left: a run reads its turn, the numbers and the waiting files, and ends.
    const meter = await meterSql();
    try {
      expect(await meter.during(() => sweepVersions({ signal }))).toHaveLength(5);
    } finally {
      await meter.close();
    }
  });

  test("removed versions wait in the deletion queue, and an object another file names stays", async () => {
    const id = await file("a.txt", 3);
    const copy = await file("copy.txt", 1);
    await sql`UPDATE filesv2.s3_revisions SET object_key = 'a.txt/2' WHERE entry_id = ${copy} AND retired_at IS NULL`;
    await save(LOWEST);
    await sweepVersions({ signal });
    expect(await ages(id)).toEqual([0]);
    expect(await queued()).toEqual(["a.txt/1", "a.txt/2"]);
    const deleted: string[] = [];
    const objects = {
      file: (key: string) => ({
        delete: async () => {
          deleted.push(key);
        },
      }),
    };
    await sweepObjectDeletions({ signal }, objects);
    expect(deleted).toEqual([]);
    const [due] = await sql<{ days: number }[]>`
      SELECT round(extract(epoch FROM min(due_at) - now()) / 86400)::int AS days FROM filesv2.s3_object_deletions`;
    expect(due!.days).toBe(30);
    await sql`UPDATE filesv2.s3_object_deletions SET due_at = now()`;
    await sweepObjectDeletions({ signal }, objects);
    expect(deleted).toEqual(["a.txt/1"]);
  });

  test("the numbers are kept by a client that does not know them, and a reset sets them back; the history tells both", async () => {
    expect(await readVersionNumbers()).toEqual(DEFAULT_VERSION_RETENTION);
    const chosen = { last: 5, days: 7, weeks: 4, months: 3 };
    await save(chosen);
    await save();
    await save(null);
    expect(await readVersionNumbers()).toEqual(chosen);
    await save(chosen);
    await resetConfiguration(call);
    expect(await readVersionNumbers()).toEqual(DEFAULT_VERSION_RETENTION);
    expect(await settings.read(VERSIONS_KEY)).toMatchObject({ stored: "none" });
    const events = await sql<{ reason: string | null; metadata: { versions?: unknown } }[]>`
      SELECT reason, metadata FROM audit.events ORDER BY id`;
    expect(events.map((event) => event.reason)).toEqual([
      "Versions per file: last 10, days 30, weeks 0, months 12 → last 5, days 7, weeks 4, months 3",
      null,
      null,
      null,
      "Versions per file: last 5, days 7, weeks 4, months 3 → last 10, days 30, weeks 0, months 12",
    ]);
    expect(events.map((event) => event.metadata.versions)).toEqual([
      { from: DEFAULT_VERSION_RETENTION, to: chosen },
      undefined,
      undefined,
      undefined,
      { from: chosen, to: DEFAULT_VERSION_RETENTION },
    ]);
  });

  test("an older page or script that saves without the numbers, or with null, removes no version", async () => {
    // Forty versions, of which the defaults would drop some.
    await save({ last: 40, days: 0, weeks: 0, months: 0 });
    const id = await file("a.txt", 40);
    await sweepVersions({ signal });
    // What such a client sends, read as the API reads it.
    const older = async (extra: { versions?: null }) =>
      writeConfiguration(ConfigurationInputSchema.parse(JSON.parse(JSON.stringify({ ...(await configuration()), ...extra }))), call);
    const nothingGoes = async () => {
      await sweepVersions({ signal });
      await sql.begin((tx) => pruneAfterVersion(tx, id));
      expect(await ages(id)).toHaveLength(40);
      expect(await queued()).toEqual([]);
    };
    for (const extra of [{}, { versions: null }]) {
      await older(extra);
      // No new pass starts, because the numbers did not change.
      expect([...(await sql`SELECT pending FROM filesv2.version_pass`)]).toEqual([{ pending: false }]);
      await nothingGoes();
      // It does not replace numbers that cannot be read either, so they never turn into the defaults.
      const [stored] = await sql<{ value: string }[]>`SELECT value FROM settings.entries WHERE key = ${VERSIONS_KEY}`;
      await sql`UPDATE settings.entries SET value = 'unreadable' WHERE key = ${VERSIONS_KEY}`;
      await older(extra);
      expect(await readVersionNumbers()).toBeNull();
      await nothingGoes();
      await sql`UPDATE settings.entries SET value = ${stored!.value} WHERE key = ${VERSIONS_KEY}`;
    }
    // The defaults would have dropped versions of this file.
    await save(DEFAULT_VERSION_RETENTION);
    await sweepVersions({ signal });
    expect((await ages(id)).length).toBeLessThan(40);
  });

  test("numbers made from others than the saved ones are refused as a whole, so no version goes unseen", async () => {
    const id = await file("a.txt", 40);
    const seen = DEFAULT_VERSION_RETENTION;
    const saved = { last: 10, days: 365, weeks: 0, months: 12 };
    const change = async (versions: VersionRetention, versionsBefore: VersionRetention | null, extra = {}) =>
      writeConfiguration({ ...(await configuration()), versions, versionsBefore, ...extra }, call);
    const refused = { code: "versions_changed", status: 409 };
    await change(saved, seen);
    await sweepVersions({ signal });
    const events = async () => (await sql`SELECT 1 FROM audit.events`).length;
    expect(await events()).toBe(1);
    // Raised here, but from numbers that are no longer saved: the days would fall from 365 to 30, or to 60.
    await expect(change({ ...seen, last: 20 }, seen, { activityRetentionDays: 100 })).rejects.toMatchObject(refused);
    await expect(change({ ...seen, days: 60 }, seen)).rejects.toMatchObject(refused);
    // Numbers that could not be read when somebody looked, and can be by now.
    await expect(change({ ...seen, last: 20 }, null)).rejects.toMatchObject(refused);
    expect(await readVersionNumbers()).toEqual(saved);
    // Nothing of the refused request is saved, no pass starts and the history has no entry.
    expect((await readConfiguration()).activityRetentionDays).toBe(365);
    expect([...(await sql`SELECT pending FROM filesv2.version_pass`)]).toEqual([{ pending: false }]);
    expect(await events()).toBe(1);
    await sweepVersions({ signal });
    expect(await ages(id)).toHaveLength(40);
    // Two people who saved the same numbers do not disturb each other.
    await change(saved, seen);
    // From the saved numbers it works, also when neither they nor the configuration can be read.
    await change({ ...saved, last: 20 }, saved);
    expect(await readVersionNumbers()).toEqual({ ...saved, last: 20 });
    const input = await configuration();
    await sql`UPDATE settings.entries SET value = 'unreadable' WHERE key = ${CONFIGURATION_KEY}`;
    await expect(writeConfiguration({ ...input, versions: saved, versionsBefore: seen }, call)).rejects.toMatchObject(refused);
    await writeConfiguration({ ...input, versions: saved, versionsBefore: null }, call);
    expect(await readVersionNumbers()).toEqual(saved);
  });

  test("a number outside its limits is refused by name and changes nothing", async () => {
    for (const [field, value] of [
      ["last", 0],
      ["last", 101],
      ["days", -1],
      ["weeks", 1.5],
      ["months", 121],
    ] as const)
      await expect(save({ ...DEFAULT_VERSION_RETENTION, [field]: value })).rejects.toMatchObject({
        code: `versions_${field}`,
        status: 400,
      });
    expect(await settings.read(VERSIONS_KEY)).toMatchObject({ stored: "none" });
    expect((await sql`SELECT 1 FROM audit.events`).length).toBe(0);
  });

  test("while the settings cannot be read nothing is removed, and maintenance catches up once they can", async () => {
    await save(LOWEST);
    await sweepVersions({ signal });
    for (const key of [CONFIGURATION_KEY, VERSIONS_KEY]) {
      const id = await file(`${key}.txt`, 15);
      const [stored] = await sql<{ value: string }[]>`SELECT value FROM settings.entries WHERE key = ${key}`;
      await sql`UPDATE settings.entries SET value = 'unreadable' WHERE key = ${key}`;
      await sql`UPDATE filesv2.version_pass SET pending = true`;
      expect(await readVersionNumbers()).toBeNull();
      // Neither maintenance nor a new version falls back to the defaults, which would drop some of these fifteen.
      expect(await sweepVersions({ signal })).toMatchObject({ state: "paused", removed: 0 });
      await sql`UPDATE filesv2.version_pass SET pending = false`;
      await sql.begin((tx) => pruneAfterVersion(tx, id));
      expect(await ages(id)).toHaveLength(15);
      await sql`UPDATE settings.entries SET value = ${stored!.value} WHERE key = ${key}`;
      expect(await sweepVersions({ signal })).toMatchObject({ state: "idle", removed: 14 });
      expect(await ages(id)).toEqual([0]);
    }
  });

  test("one file with many versions goes in steps, an interruption costs none of them, and the next run continues", async () => {
    const big = await file("big.txt", 130);
    const others = [await file("one.txt", 12), await file("two.txt", 12)];
    await save({ last: 3, days: 0, weeks: 0, months: 0 });
    const tuning = { page: 40, batch: 20 };
    // One step per run, as if the process stopped after each.
    const stopping = () => {
      const stop = new AbortController();
      let beats = 0;
      return sweepVersions(
        {
          signal: stop.signal,
          heartbeat: async () => {
            if (++beats === 1) queueMicrotask(() => stop.abort());
          },
        },
        tuning,
      );
    };
    let removed = 0;
    let runs = 0;
    while (runs++ < 40) {
      const run = await stopping();
      expect(run.steps).toBeLessThanOrEqual(1);
      expect(run.removed).toBeLessThanOrEqual(60);
      removed += run.removed;
      if (run.state === "idle") break;
    }
    expect(runs).toBeGreaterThan(6);
    expect(removed).toBe(127 + 9 + 9);
    for (const id of [big, ...others]) expect(await ages(id)).toEqual([0, 1, 2]);
  });

  test("numbers that change while maintenance runs count from the next step on, and it starts again", async () => {
    const files = await Promise.all(Array.from({ length: 6 }, (_, index) => file(`file-${index}.txt`, 20)));
    const kept = async () => (await Promise.all(files.map(ages))).map((versions) => versions.length).sort((a, b) => a - b);
    await save(LOWEST);
    // Two steps: a page of thirty versions holds one whole file and the start of the next.
    let steps = 0;
    const stop = new AbortController();
    await sweepVersions(
      {
        signal: stop.signal,
        heartbeat: async () => {
          if (++steps === 2) stop.abort();
        },
      },
      { page: 30 },
    ).catch(() => {});
    const afterLow = await kept();
    expect(afterLow.filter((count) => count === 1).length).toBeGreaterThan(0);
    expect(afterLow.filter((count) => count === 20).length).toBeGreaterThan(0);
    // Back to high numbers: what was not reached yet keeps ten, not one.
    await save({ last: 10, days: 0, weeks: 0, months: 0 });
    expect(await sweepVersions({ signal }, { page: 30 })).toMatchObject({ state: "idle" });
    expect(await kept()).toEqual(afterLow.map((count) => Math.min(count, 10)));
    // And low once more, through files the first pass had already passed.
    await save(LOWEST);
    expect(await sweepVersions({ signal }, { page: 30 })).toMatchObject({ state: "idle" });
    expect(await kept()).toEqual([1, 1, 1, 1, 1, 1]);
  });

  test("lower numbers in the middle of a pass send it back to the files it has already passed", async () => {
    const files = await Promise.all(Array.from({ length: 6 }, (_, index) => file(`file-${index}.txt`, 20)));
    const kept = async () => (await Promise.all(files.map(ages))).map((versions) => versions.length).sort((a, b) => a - b);
    await save({ last: 15, days: 0, weeks: 0, months: 0 });
    let steps = 0;
    const stop = new AbortController();
    await sweepVersions(
      {
        signal: stop.signal,
        heartbeat: async () => {
          if (++steps === 2) stop.abort();
        },
      },
      { page: 30 },
    );
    // The pass stands in the middle: it has a place, some files are done and others are not.
    expect([...(await sql`SELECT pending, after_id IS NOT NULL AS placed FROM filesv2.version_pass`)]).toEqual([
      { pending: true, placed: true },
    ]);
    expect(new Set(await kept())).toEqual(new Set([15, 20]));
    await save({ last: 2, days: 0, weeks: 0, months: 0 });
    expect(await sweepVersions({ signal }, { page: 30 })).toMatchObject({ state: "idle" });
    expect(await kept()).toEqual([2, 2, 2, 2, 2, 2]);
  });

  test("a save waits for the running step and for a running upload, and nobody applies the old numbers after it", async () => {
    const id = await file("a.txt", 20);
    await save({ last: 5, days: 0, weeks: 0, months: 0 });
    let saved = false;
    let saving: Promise<void> | undefined;
    await sweepVersions(
      { signal },
      {
        beforePrune: async () => {
          saving ??= save({ last: 12, days: 0, weeks: 0, months: 0 }).then(() => {
            saved = true;
          });
          await until(someoneWaits);
          expect(saved).toBe(false);
        },
      },
    );
    await saving;
    // The step that had begun with five finished first; the new numbers cannot bring those versions back.
    expect(await ages(id)).toHaveLength(5);

    const upload = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<VersionRetention | null>();
    const writer = sql.begin(async (tx) => {
      holding.resolve(await lockVersionNumbers(tx));
      await upload.promise;
    });
    expect(await holding.promise).toMatchObject({ last: 12 });
    saved = false;
    const next = save(LOWEST).then(() => {
      saved = true;
    });
    await until(someoneWaits);
    expect(saved).toBe(false);
    upload.resolve();
    await Promise.all([writer, next]);
    expect(await readVersionNumbers()).toEqual(LOWEST);
  });

  test("a second process leaves at once while a step runs, and no version is removed twice", async () => {
    await Promise.all(Array.from({ length: 4 }, (_, index) => file(`file-${index}.txt`, 10)));
    await save(LOWEST);
    let second: Awaited<ReturnType<typeof sweepVersions>> | undefined;
    const first = await sweepVersions(
      { signal },
      {
        beforePrune: async () => {
          second ??= await sweepVersions({ signal });
        },
      },
    );
    expect(second).toEqual({ state: "busy", steps: 0, removed: 0, failed: 0 });
    expect(first.removed).toBe(36);
    expect(await queued()).toHaveLength(36);
  });

  test("a file that fails does not stop the others; it is logged and tried again, later each time", async () => {
    const files = await Promise.all(Array.from({ length: 3 }, (_, index) => file(`file-${index}.txt`, 4)));
    const bad = files[1]!;
    await save(LOWEST);
    const failing = {
      beforePrune: async (tx: typeof sql, ids: readonly string[]) => {
        // A database error, which ends the savepoint it happens in.
        if (ids.includes(bad)) await tx`SELECT 1 / 0`;
      },
    };
    expect(await sweepVersions({ signal }, failing)).toEqual({ state: "idle", steps: 1, removed: 6, failed: 1 });
    expect(await ages(files[0]!)).toEqual([0]);
    expect(await ages(files[2]!)).toEqual([0]);
    expect(await ages(bad)).toHaveLength(4);
    expect(await checks()).toMatchObject([{ entry_id: bad, attempts: 1, minutes: 1 }]);
    await dueNow();
    expect(await sweepVersions({ signal }, failing)).toMatchObject({ steps: 1, removed: 0, failed: 1 });
    expect(await checks()).toMatchObject([{ entry_id: bad, attempts: 2, minutes: 5 }]);
    await dueNow();
    expect(await sweepVersions({ signal })).toMatchObject({ removed: 3, failed: 0 });
    expect(await checks()).toEqual([]);
  });

  test("a file somebody works on is not waited for, and a version pinned meanwhile stays", async () => {
    const id = await file("a.txt", 4);
    const gone = await file("gone.txt", 4);
    const root = new S3RootClient(S3_ROOT);
    const [oldest] = await sql<{ id: string }[]>`
      SELECT id FROM filesv2.s3_revisions WHERE entry_id = ${id} AND retired_at IS NOT NULL ORDER BY retired_at LIMIT 1`;
    await save(LOWEST);
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM filesv2.s3_entries WHERE id = ANY(${sql.array([id, gone], "uuid")}::uuid[]) FOR UPDATE`;
      expect(await sweepVersions({ signal })).toMatchObject({ state: "idle", removed: 0 });
    });
    expect((await checks()).map((row) => row.minutes)).toEqual([1, 1]);
    await root.updateVersion("a.txt", oldest!.id, { pinned: true });
    await root.remove("gone.txt");
    await dueNow();
    expect(await sweepVersions({ signal })).toMatchObject({ removed: 2, failed: 0 });
    expect(await ages(id)).toEqual([0, 3]);
    // A file deleted for good leaves no row behind.
    expect(await checks()).toEqual([]);
  });

  test("an upload removes a bounded part and leaves the rest to maintenance", async () => {
    const id = await file("a.txt", 400);
    await save(LOWEST);
    await sql`UPDATE filesv2.version_pass SET pending = false`;
    await sql.begin((tx) => pruneAfterVersion(tx, id));
    expect(await ages(id)).toHaveLength(300);
    expect((await checks()).map((row) => row.entry_id)).toEqual([id]);
    expect(await sweepVersions({ signal })).toMatchObject({ state: "idle", removed: 299 });
    expect(await ages(id)).toEqual([0]);
  });

  test("the index for the newest versions of a file can be built", async () => {
    expect(await ensureConcurrentIndexes(VERSION_INDEXES, { log: logger("filesv2:test"), purpose: "file versions" })).toBe("built");
  });
});
