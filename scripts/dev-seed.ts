#!/usr/bin/env bun
/**
 * dev:seed — made-up data for the running development stack: a notebook, a space with tasks, a Grids base with
 * one table, and a mailbox with one conversation. It uses the applications' public APIs. Mail has none for
 * receiving a message, so its browser smoke fills the mailbox and keeps it.
 */
import { join } from "node:path";
import { $ } from "bun";
import { devSession } from "./dev-session";

if (process.argv.length > 2) {
  console.log("Usage: bun run dev:seed\nLoad made-up data into the running development apps. Skips what is already there.");
  process.exit(process.argv.includes("--help") ? 0 : 1);
}

const api = await devSession();
type Created = { id: string; schemaVersion: number };
const create = async (path: string, input: unknown) => (await api.request(path, "POST", input)) as { id: string };

/** Fills one app once. An app that does not run has no route behind the gateway. */
const seed = async (app: string, list: string, name: string, fill: () => Promise<unknown>) => {
  if ((await api.response(list)).status === 404) return;
  if (!JSON.stringify(await api.request(list)).includes(`"${name}`)) await fill();
  console.log(`✓ "${name}" at ${api.origin}/app/${app}`);
};

await seed("notebooks", "/api/notebooks", "Demo notebook", async () => {
  const notebook = await create("/api/notebooks", { name: "Demo notebook", welcomeNote: false });
  await create(`/api/notebooks/${notebook.id}/notes`, { contentMd: "# Trip plan\n\nBook the train for Friday.\n" });
});

await seed("spaces", "/api/spaces", "Demo space", async () => {
  const space = await create("/api/spaces", { name: "Demo space", starter: "tasks" });
  const { columns } = (await api.request(`/api/spaces/${space.id}`)) as { columns: { id: string }[] };
  for (const title of ["Order name tags", "Send the agenda", "Book the room"])
    await create(`/api/spaces/${space.id}/items`, { columnId: columns[0]!.id, title });
});

await seed("grids", "/api/grids/bases", "Demo inventory", async () => {
  // Grids keeps its bases on the rsql server, whose address and token are admin settings that a new stack lacks.
  const settings = "/api/admin/core/settings";
  const { items } = (await api.request(`${settings}/entries?group=rsql`)) as { items: { key: string; value: unknown }[] };
  if (!items.find(({ key }) => key === "rsql.url")?.value) {
    const credentials = await Bun.file(join(import.meta.dir, "../.local/rsql/credentials.env")).text();
    const token = /^RSQL_API_TOKEN=(.+)$/m.exec(credentials)?.[1];
    await api.request(settings, "PUT", { updates: { "rsql.url": "http://rsql:8080", "rsql.api_token": token } });
  }
  // Not from a template: those carry Code, which waits for the runner app.
  const base = (await api.request("/api/grids/bases", "POST", { name: "Demo inventory" })) as Created;
  const tables = `/api/grids/bases/${base.id}/tables`;
  const table = (await api.request(tables, "POST", { version: base.schemaVersion, name: "Items", recordName: "Item" })) as Created;
  const fields = [
    { id: "name", name: "Name", type: "text", required: true },
    { id: "quantity", name: "Quantity", type: "integer" },
  ];
  await api.request(`${tables}/${table.id}/fields`, "PUT", { version: table.schemaVersion, fields });
  for (const values of [
    { name: "Projector", quantity: 2 },
    { name: "Name tag", quantity: 40 },
  ])
    await api.request(`${tables}/${table.id}/records`, "POST", { values });
});

await seed("mail", "/api/mail/mailboxes", "Mail browser smoke", async () => {
  const smoke = join(import.meta.dir, "../apps/cloud/services/mail/scripts/browser-smoke.ts");
  const host = (key: string, fallback: number) => `127.0.0.1:${process.env[key] ?? fallback}`;
  // The smoke also writes to the stack's own database, at the address the host sees.
  await $`${process.execPath} ${smoke} --base-url ${api.origin} --keep`.env({
    ...process.env,
    DATABASE_URL: `postgresql://ipa:ipa@${host("CLOUD_DEV_POSTGRES_PORT", 5432)}/ipa`,
    REDIS_URL: `redis://${host("CLOUD_DEV_VALKEY_PORT", 6379)}`,
    NATS_SERVERS: `nats://${host("CLOUD_DEV_NATS_PORT", 4222)}`,
    NATS_IGNORE_CLUSTER_UPDATES: "true",
    SYNC_NAMESPACE: "dev",
    SYNC_REPLICAS: "1",
    APP_SECRET: "dev-secret-change-me-in-production",
  });
});
process.exit(0);
