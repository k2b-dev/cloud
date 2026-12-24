import { afterAll, expect, spyOn, test } from "bun:test";
import * as assistant from "../../apps/cloud/services/assistant/src/migrate";
import { closePlatformClients, sql } from "../../packages/cloud/src/runtime/clients";
import { connections } from "../../packages/cloud/src/runtime/connections";
import * as concurrentIndexes from "../../packages/cloud/src/services/concurrent-index";
import { requireDatabaseUrl, suiteFor } from "../../scripts/fixtures/test-infra";
import { migrateIntegrationDatabase } from "./integration-migrations";

afterAll(closePlatformClients);

suiteFor("database")("direct migration fixture", () => {
  test("initializes the selected target before loading production migrations", async () => {
    const settle = concurrentIndexes.settleBackgroundIndexBuilds;
    const migrateAssistant = assistant.migrateAssistant;
    let indexesSettled = false;
    const settling = spyOn(concurrentIndexes, "settleBackgroundIndexBuilds").mockImplementation(async (...args) => {
      const result = await settle(...args);
      indexesSettled = result;
      return result;
    });
    const migrating = spyOn(assistant, "migrateAssistant").mockImplementation(async () => {
      // Check the phase boundary even when the small fixture indexes happened to finish before Assistant started.
      expect(indexesSettled).toBe(true);
      expect(await settle(0)).toBe(true);
      await migrateAssistant();
    });
    try {
      await migrateIntegrationDatabase();
      expect(migrating).toHaveBeenCalledTimes(1);
    } finally {
      migrating.mockRestore();
      settling.mockRestore();
      await settle();
    }
    expect(connections().database.url).toBe(requireDatabaseUrl());
    const [row] = await sql`SELECT current_database() AS name, to_regclass('settings.entries') IS NOT NULL AS migrated`;
    expect(row.name).toBe(decodeURIComponent(new URL(requireDatabaseUrl()).pathname.slice(1)));
    expect(row.migrated).toBe(true);
    const indexes = await sql<{ name: string }[]>`SELECT c.relname AS name FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
      WHERE c.relnamespace='ai'::regnamespace AND i.indisvalid AND i.indisready AND i.indislive
        AND c.relname IN ('inference_calls_all_turn','idx_ai_conversations_owner_sidebar','idx_ai_conversations_account_sidebar')`;
    expect(indexes.map((index) => index.name).sort()).toEqual([
      "idx_ai_conversations_account_sidebar",
      "idx_ai_conversations_owner_sidebar",
      "inference_calls_all_turn",
    ]);
  }, 120_000);
});
