import { afterAll, beforeAll, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { migrate as migrateAuth } from "../../../../../apps/cloud/services/core/src/migrate/core/auth";
import { databaseSuite, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { compileCapabilityManifest } from "../../capabilities/testing";
import { defineCapabilities } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { applyCapabilityRevisions } from "./capability-revisions";

const suite = databaseSuite();

const manifest = (appId: string) =>
  compileCapabilityManifest(
    appId,
    defineCapabilities({
      protocolVersion: 2,
      queries: {
        "thing.find": {
          title: "Find things",
          description: "Finds things by name.",
          input: z.object({ name: z.string().max(100).describe("Name to find.") }).strict(),
          data: z.array(z.object({ id: z.string() }).strict()).max(10),
          openWorld: false,
          run: async () => ok({ data: [] }),
        },
      },
    }),
  );

suite("capability revisions before Core has migrated", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("capability_revisions_schema");
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("an app that starts before Core's tables exist waits for them instead of failing", async () => {
    const controller = new AbortController();
    controller.abort();
    // With no allowance left, the start ends with an error that names what it waited for.
    await expect(applyCapabilityRevisions("early", manifest("early"), { signal: controller.signal })).rejects.toThrow(
      "Core did not create the capability revision tables within the startup allowance",
    );

    let outcome: "resolved" | "rejected" | undefined;
    const waiting = applyCapabilityRevisions("early", manifest("early")).then(
      (result) => {
        outcome = "resolved";
        return result;
      },
      (error: unknown) => {
        outcome = "rejected";
        throw error;
      },
    );
    // The first read fails at once on the empty database; the start keeps waiting instead of rejecting.
    await Bun.sleep(100);
    expect(outcome).toBeUndefined();
    const [missing] = await sql<{ table: string | null }[]>`SELECT to_regclass('auth.capability_revisions')::text AS table`;
    expect(missing?.table).toBeNull();

    await migrateAuth();
    expect(await waiting).toEqual({ mandates: 0, codes: 0, activations: 0, lowered: 0 });
  });
});
