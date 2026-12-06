import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { chatPageManifest } from "./chat-pages.test-fixture";
import { backfillCodePages } from "./page-backfill";
import { deriveStoredCodePages } from "./page-links";

databaseSuite()("Code page derivation upgrade", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("core_code_page_backfill");
    await migrateAuth();
    await migrateCode();
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("pre-column versions resume one committed manifest at a time without changing executable evidence", async () => {
    const [user] = await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('page-backfill','local','user') RETURNING id`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title) VALUES('c_backfill','person',${user!.id}::uuid,'Backfill')`;
    await sql`ALTER TABLE code.versions DROP COLUMN checked_pages`;
    for (const [index, manifest] of [chatPageManifest, { ...chatPageManifest, version: 2 }].entries())
      await sql`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes)
        VALUES('c_backfill',${index + 1},'{}','',${"a".repeat(64)},${"b".repeat(64)},${JSON.stringify(manifest)}::text::jsonb,0,0)`;
    const before = await sql`SELECT id,manifest FROM code.versions ORDER BY id`;
    await migrateCode();
    expect(await backfillCodePages()).toBe(true);
    expect((await sql`SELECT count(*)::int AS pending FROM code.versions WHERE checked_pages IS NULL`)[0]!.pending).toBe(1);
    await migrateCode();
    expect(await backfillCodePages()).toBe(true);
    expect(await backfillCodePages()).toBe(false);
    expect(await sql`SELECT id,manifest FROM code.versions ORDER BY id`).toEqual(before);
    const rows = await sql<{ id: string; manifest: unknown; checked_pages: unknown; pending: boolean }[]>`
      SELECT id,manifest,checked_pages,checked_pages IS NULL AS pending FROM code.versions ORDER BY number`;
    expect(rows.map((row) => row.pending)).toEqual([false, false]);
    expect(rows[0]!.checked_pages).toEqual(deriveStoredCodePages("c_backfill", chatPageManifest));
    expect(rows[1]!.checked_pages).toBeNull();
    await expect(sql`UPDATE code.versions SET checked_pages='[]'::jsonb WHERE id=${rows[0]!.id}::uuid`).rejects.toThrow("immutable");
    await expect(sql`UPDATE code.versions SET manifest='{}'::jsonb WHERE id=${rows[0]!.id}::uuid`).rejects.toThrow("immutable");
  });
});
