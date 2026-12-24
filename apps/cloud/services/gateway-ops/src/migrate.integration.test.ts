import { expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { testFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";
import { listRegisteredApps, upsertRegisteredApps } from "./registered-apps";

const dbTest = testFor("database");

dbTest("discards malformed registry snapshots without resetting valid metadata or webhook configuration", async () => {
  await migrate();
  const prefix = crypto.randomUUID();
  const webhook = crypto.randomUUID();
  await sql`INSERT INTO gateway.health_webhooks(id,name,url,send_on) VALUES (${webhook}::uuid,'preserve','https://example.test','["error"]'::jsonb)`;
  try {
    for (let index = 0; index < 8; index++) {
      await sql`INSERT INTO gateway.registered_apps(id,name,icon,description,base_url,routes,appearance,runtime,nav,capabilities,legal_links,widgets)
        VALUES (${`${prefix}-${index}`},'app','icon','description','https://example.test',
          ${index === 1 ? "[]" : []}::jsonb,${index === 2 ? "{}" : {}}::jsonb,${index === 3 ? "{}" : {}}::jsonb,
          ${index === 4 ? "{}" : {}}::jsonb,${index === 5 ? "{}" : {}}::jsonb,${index === 6 ? "[]" : []}::jsonb,${index === 7 ? "[]" : []}::jsonb)`;
    }
    await migrate();
    const first = await sql`SELECT * FROM gateway.registered_apps WHERE id LIKE ${`${prefix}%`} ORDER BY id`;
    expect(first).toHaveLength(1);
    expect(first[0].id).toBe(`${prefix}-0`);
    const configuration = await sql`SELECT * FROM gateway.health_webhooks WHERE id=${webhook}::uuid`;
    await migrate();
    expect(await sql`SELECT * FROM gateway.registered_apps WHERE id LIKE ${`${prefix}%`} ORDER BY id`).toEqual(first);
    expect(await sql`SELECT * FROM gateway.health_webhooks WHERE id=${webhook}::uuid`).toEqual(configuration);
  } finally {
    await sql`DELETE FROM gateway.registered_apps WHERE id LIKE ${`${prefix}%`}`;
    await sql`DELETE FROM gateway.health_webhooks WHERE id=${webhook}::uuid`;
  }
});

dbTest("retains declared platform permissions in persistent app snapshots", async () => {
  await migrate();
  const id = `outgoing-mail-${crypto.randomUUID()}`;
  try {
    await upsertRegisteredApps([
      {
        id,
        name: "Inventory",
        icon: "mail",
        description: "Inventory",
        routes: [],
        baseUrl: "http://inventory:3000",
        platformPermissions: ["mail:send"],
      },
    ]);
    expect((await listRegisteredApps()).find((app) => app.id === id)?.platformPermissions).toEqual(["mail:send"]);
  } finally {
    await sql`DELETE FROM gateway.registered_apps WHERE id = ${id}`;
  }
});
