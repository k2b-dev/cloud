import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { createDisposableDatabase, databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { createCatalogPublication } from "../_internal/catalog-publication";
import { appSkillManifestHash, registerAppSkills, skill } from "../ai/app-skills";
import { APP_CATALOG_RETENTION_MS, appCatalogExists, cleanupAppCatalogs, usesLegacyCatalogRenewal } from "./app-catalog-store";

const epoch = Date.UTC(2030, 0, 1);
const source = skill({ markdown: "---\nname: inventory-counting\ndescription: Count inventory.\n---\nCount each item." });
const registration = (id: string, skills = [source]) => ({
  id,
  skills: { manifestHash: appSkillManifestHash(skills) },
});
const registrations = (ids: string[]) => ids.map((id) => registration(id));

databaseSuite()("registry-owned app catalog retention", () => {
  let db: SQL;
  let disposable: Awaited<ReturnType<typeof createDisposableDatabase>>;
  beforeAll(async () => {
    disposable = await createDisposableDatabase("app_catalogs");
    db = new SQL(disposable.url, { max: 2 });
    // Catalog shape published in 0.55.0, with the additive retention column from Core's migration.
    await db`CREATE SCHEMA ai`.simple();
    await db`CREATE TABLE ai.app_skill_catalogs (
      app_id text NOT NULL, manifest_hash text NOT NULL, skills jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
      unregistered_at timestamptz, PRIMARY KEY (app_id, manifest_hash)
    )`.simple();
  });
  beforeEach(async () => {
    await db`TRUNCATE ai.app_skill_catalogs`.simple();
  });
  afterAll(async () => {
    await db?.close();
    await disposable?.drop();
  });

  test("live catalogs survive old timestamps, old publishers, and hour-long idle; removal waits a day and return cancels it", async () => {
    const ids = ["healthy", "removed", "returning", "legacy"];
    const manifest = appSkillManifestHash([source]);
    for (const id of ids) {
      expect(await registerAppSkills(id, [source], manifest, db)).toBe(true);
    }
    // Simulate a quiet app far beyond the previous six-minute expiry.
    await db`UPDATE ai.app_skill_catalogs SET last_seen_at=${new Date(epoch - APP_CATALOG_RETENTION_MS * 2)}`;
    expect(await cleanupAppCatalogs(registrations(ids), db, new Date(epoch))).toBeNull();
    expect(await cleanupAppCatalogs(registrations(ids), db, new Date(epoch + 60 * 60_000))).toBeNull();

    // These are the same renewal statements used by @k2b/cloud 0.55.0. They neither duplicate nor control retention.
    for (let round = 0; round < 60; round++) {
      await db`UPDATE ai.app_skill_catalogs SET last_seen_at=now() WHERE app_id='legacy' RETURNING app_id`;
    }
    for (const table of ["ai.app_skill_catalogs"]) {
      expect(await db.unsafe<{ app_id: string }[]>(`SELECT app_id FROM ${table} ORDER BY app_id`)).toEqual(
        ids.toSorted().map((app_id) => ({ app_id })),
      );
    }
    const goneAt = epoch + 60 * 60_000;
    expect(await cleanupAppCatalogs(registrations(["healthy", "legacy"]), db, new Date(goneAt))).toBe(goneAt + APP_CATALOG_RETENTION_MS);
    await cleanupAppCatalogs(registrations(["healthy", "legacy", "returning"]), db, new Date(goneAt + APP_CATALOG_RETENTION_MS - 1));
    // Continued legacy writes cannot save an app that really left the registry.
    await db`UPDATE ai.app_skill_catalogs SET last_seen_at=now() WHERE app_id='removed'`;
    expect(
      await cleanupAppCatalogs(registrations(["healthy", "legacy", "returning"]), db, new Date(goneAt + APP_CATALOG_RETENTION_MS)),
    ).toBeNull();
    for (const table of ["ai.app_skill_catalogs"]) {
      expect(await db.unsafe<{ app_id: string }[]>(`SELECT app_id FROM ${table} ORDER BY app_id`)).toEqual(
        ["healthy", "legacy", "returning"].map((app_id) => ({ app_id })),
      );
    }
  });

  test("publication cancels removal before Core observes the returning registration at the day boundary", async () => {
    const hash = appSkillManifestHash([source]);
    await registerAppSkills("boundary", [source], hash, db);
    await cleanupAppCatalogs([], db, new Date(epoch));
    // Startup returns just before the deadline. Core still has the preceding, empty registry snapshot.
    await registerAppSkills("boundary", [source], hash, db);
    for (const table of ["ai.app_skill_catalogs"] as const) {
      expect(await db.unsafe<{ unregistered_at: Date | null }[]>(`SELECT unregistered_at FROM ${table}`)).toEqual([
        { unregistered_at: null },
      ]);
    }
    await cleanupAppCatalogs([], db, new Date(epoch + APP_CATALOG_RETENTION_MS));
    expect(await appCatalogExists("ai.app_skill_catalogs", "boundary", hash, db)).toBe(true);
    await cleanupAppCatalogs([registration("boundary")], db, new Date(epoch + APP_CATALOG_RETENTION_MS));
    for (const table of ["ai.app_skill_catalogs"] as const) {
      expect(await db.unsafe<{ unregistered_at: Date | null }[]>(`SELECT unregistered_at FROM ${table}`)).toEqual([
        { unregistered_at: null },
      ]);
    }
  });

  test("active publishers repair missing rows and older Core schemas without periodic writes", async () => {
    const hash = appSkillManifestHash([source]);
    const publishSkills = createCatalogPublication();
    let writes = 0;
    let warnings = 0;
    const onMissing = () => {
      warnings++;
    };
    const heartbeat = async () => {
      await publishSkills(
        hash,
        async () => {
          writes++;
          return registerAppSkills("repair", [source], hash, db);
        },
        {
          force: usesLegacyCatalogRenewal("ai.app_skill_catalogs"),
          verify: () => appCatalogExists("ai.app_skill_catalogs", "repair", hash, db),
          onMissing,
        },
      );
    };
    await heartbeat();
    for (let round = 0; round < 60; round++) await heartbeat();
    expect(writes).toBe(1);
    // A restore or manual deletion loses the source rows while the process's successful hash cache remains.
    await db`DELETE FROM ai.app_skill_catalogs`;
    await heartbeat();
    expect(writes).toBe(2);
    expect(warnings).toBe(1);
    await heartbeat();
    expect(writes).toBe(2);
    // Third-party publishers may upgrade before Core: renew timestamps until its schema upgrades.
    await db`ALTER TABLE ai.app_skill_catalogs DROP COLUMN unregistered_at`.simple();
    try {
      await db`DELETE FROM ai.app_skill_catalogs`;
      await heartbeat();
      expect(writes).toBe(3);
      expect(warnings).toBe(2);
      expect(await appCatalogExists("ai.app_skill_catalogs", "repair", hash, db)).toBe(true);
      expect(usesLegacyCatalogRenewal("ai.app_skill_catalogs")).toBe(true);
      for (let minute = 0; minute < 60; minute++) {
        for (const table of ["ai.app_skill_catalogs"] as const)
          await db.unsafe(`UPDATE ${table} SET last_seen_at=now() - interval '5 minutes'`);
        await heartbeat();
        for (const table of ["ai.app_skill_catalogs"] as const) {
          // Old Core's expiry must not delete a healthy app between its own heartbeats.
          await db.unsafe(`DELETE FROM ${table} WHERE last_seen_at < now() - interval '6 minutes'`);
          expect(await db.unsafe(`SELECT 1 FROM ${table}`)).toHaveLength(1);
        }
      }
      expect(writes).toBe(63);
      expect(warnings).toBe(2);
    } finally {
      await db`ALTER TABLE ai.app_skill_catalogs ADD COLUMN unregistered_at timestamptz`.simple();
    }
    await heartbeat(); // The first renewal against upgraded Core clears legacy mode for the Skill catalog.
    expect(writes).toBe(64);
    expect(usesLegacyCatalogRenewal("ai.app_skill_catalogs")).toBe(false);
    await heartbeat();
    expect(writes).toBe(64);
  });
});
