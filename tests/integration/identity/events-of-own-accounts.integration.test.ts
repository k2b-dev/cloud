// The account that a person created for themselves, and the places of the events of every application: it may read a place
// while it has access to it, and not while that access is at rest, after it has ended, while the account is disabled, and
// while the person may not sign in.

import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { chatCapabilities } from "../../../apps/cloud/services/chat/src/capabilities";
import { contactsCapabilities } from "../../../apps/cloud/services/contacts/src/capabilities";
import { aiCapabilities } from "../../../apps/cloud/services/core/src/capabilities";
import { filesCapabilities } from "../../../apps/cloud/services/filesv2/src/capabilities";
import { app as filesApp } from "../../../apps/cloud/services/filesv2/src/config";
import { entryRefId } from "../../../apps/cloud/services/filesv2/src/resource-ref";
import { defaultConfiguration } from "../../../apps/cloud/services/filesv2/src/service/stored-configuration";
import { gridsCapabilities } from "../../../apps/cloud/services/grids/src/capabilities";
import { mailCapabilities } from "../../../apps/cloud/services/mail/src/capabilities";
import { notebooksCapabilities } from "../../../apps/cloud/services/notebooks/src/capabilities";
import { spacesCapabilities } from "../../../apps/cloud/services/spaces/src/capabilities";
import { compileCapabilities, invokeCompiledCapability } from "../../../packages/cloud/src/_internal/capabilities";
import type { CapabilityDefinitions, ResourcePrincipal } from "../../../packages/cloud/src/contracts/capabilities";
import { ResourceReadableDataSchema } from "../../../packages/cloud/src/contracts/capabilities";
import { DEFAULT_LINUX_IDENTITY_CONFIGURATION } from "../../../packages/cloud/src/contracts/posix";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createAccess } from "../../../packages/cloud/src/server";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { coreSettings } from "../../../packages/cloud/src/services/settings/api";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../scripts/fixtures/test-short-id";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("own_account_events");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

type Place = {
  definitions: CapabilityDefinitions;
  /** The type of the places that the events of this application name. */
  type: string;
  add: (personId: string) => Promise<{ id: string; ref: string }>;
  link: (id: string, accessId: string, personId: string) => Promise<unknown>;
};
const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
const places: Record<string, Place> = {
  spaces: {
    definitions: spacesCapabilities,
    type: "space",
    add: async () => {
      const ref = testShortId();
      return { id: idOf(await sql`INSERT INTO spaces.spaces (short_id, name) VALUES (${ref}, 'Place') RETURNING id`), ref };
    },
    link: (id, accessId) => sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${id}::uuid, ${accessId}::uuid)`,
  },
  notebooks: {
    definitions: notebooksCapabilities,
    type: "notebook",
    add: async () => {
      const ref = testShortId();
      return { id: idOf(await sql`INSERT INTO notebooks.notebooks (short_id, name) VALUES (${ref}, 'Place') RETURNING id`), ref };
    },
    link: (id, accessId) => sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${id}::uuid, ${accessId}::uuid)`,
  },
  contacts: {
    definitions: contactsCapabilities,
    type: "book",
    add: async () => {
      const ref = testShortId();
      return { id: idOf(await sql`INSERT INTO contacts.books (short_id, name) VALUES (${ref}, 'Place') RETURNING id`), ref };
    },
    link: (id, accessId) => sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${id}::uuid, ${accessId}::uuid)`,
  },
  grids: {
    definitions: gridsCapabilities,
    type: "base",
    add: async () => {
      const id = idOf(await sql`INSERT INTO grids.bases (name) VALUES ('Place') RETURNING id`);
      return { id, ref: id };
    },
    link: (id, accessId) => sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${id}::uuid, ${accessId}::uuid)`,
  },
  mail: {
    definitions: mailCapabilities,
    type: "mailbox",
    add: async () => {
      const ref = testShortId();
      return { id: idOf(await sql`INSERT INTO mail.mailboxes (short_id, name) VALUES (${ref}, 'Place') RETURNING id`), ref };
    },
    link: (id, accessId) => sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${id}::uuid, ${accessId}::uuid)`,
  },
  chat: {
    definitions: chatCapabilities,
    type: "conversation",
    add: async (personId) => {
      const ref = testShortId();
      const rows = await sql<{ id: string }[]>`INSERT INTO chat.conversations (short_id, created_by_type, created_by_id)
        VALUES (${ref}, 'user', ${personId}::uuid) RETURNING id`;
      return { id: idOf(rows), ref };
    },
    link: (
      id,
      accessId,
      personId,
    ) => sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${id}::uuid, ${accessId}::uuid, 'member', 'user', ${personId}::uuid)`,
  },
};

/** What every application of this repository declares itself. */
const allDefinitions = async () => {
  const services = join(import.meta.dir, "../../../apps/cloud/services");
  const found: [appId: string, definitions: CapabilityDefinitions][] = [];
  for await (const file of new Bun.Glob("*/src/capabilities.ts").scan(services)) {
    const exported: Record<string, unknown> = await import(join(services, file));
    const isDefinitions = (value: unknown): value is CapabilityDefinitions =>
      typeof value === "object" && value !== null && "protocolVersion" in value;
    for (const definitions of Object.values(exported).filter(isDefinitions)) found.push([file.split("/")[0] ?? "", definitions]);
  }
  return found;
};

/** A file server with one file: `note.txt` in the home of this person. */
const serveHome = async (personId: string, uid: string) => {
  const home = `users/${uid}`;
  // Files serves the folders of people only while accounts have Linux numbers.
  await coreSettings.set(
    "linux.identity_config",
    JSON.stringify({ ...DEFAULT_LINUX_IDENTITY_CONFIGURATION, enabled: true, rangeStart: 200000, rangeEnd: 300000 }),
  );
  await sql`INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path)
    VALUES ('cloud', 'users', ${personId}::uuid, ${uid}, 'cloud', ${home})`;
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      const path = url.searchParams.get("path") ?? "";
      const directory = path === home;
      if (/\/roots\/[^/]+$/.test(url.pathname))
        return Response.json({ execution: true, stableIds: false, managed: true, index: { enabled: true }, versioning: { enabled: true } });
      if (url.pathname.endsWith("/stat") && (directory || path === `${home}/note.txt`))
        return Response.json({
          ...{ root: "cloud", path, directory, uid: 1000, gid: 1000, mode: directory ? "0700" : "0600", size: 0 },
          modified: "2026-10-20T12:00:00Z",
        });
      if (url.pathname.includes("acl")) return Response.json({ entries: [{ tag: "owner", permissions: directory ? "rwx" : "rw-" }] });
      return Response.json({ error: "not_found" }, { status: 404 });
    },
  });
  const configuration = spyOn(filesApp.settings, "read").mockResolvedValue({
    value: JSON.stringify({
      ...defaultConfiguration,
      url: `http://127.0.0.1:${server.port}`,
      token: "fixture",
      cloud: { ...defaultConfiguration.cloud, enabled: true },
    }),
    stored: "readable",
  });
  const file = entryRefId(`cloud:users:${personId}`, "note.txt");
  if (!file) throw new Error("The file has no reference");
  return {
    file,
    async [Symbol.asyncDispose]() {
      configuration.mockRestore();
      await server.stop(true);
    },
  };
};

/** The answer of the application to the question that Core asks before it delivers an event. */
const mayRead = async (definitions: CapabilityDefinitions, appId: string, type: string, id: string, principal: ResourcePrincipal) => {
  const compiled = compileCapabilities(appId, definitions);
  const operation = compiled.queries.get(`${type}.readable`);
  if (!operation) throw new Error(`${appId} answers no question about ${type}`);
  const answer = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: `${type}.readable`,
    expectedSchemaHash: operation.manifest.schemaHash,
    input: { id, principals: [principal] },
    context: {
      actor: { kind: "app", appId: "core" },
      accessSubject: { type: "none" },
      user: null,
      locale: "en",
      requestId: "events-of-own-accounts",
      origin: "app",
      signal: new AbortController().signal,
    },
  });
  if (!answer.ok) throw new Error(`${appId}: ${answer.error.code} ${answer.error.message}`);
  return ResourceReadableDataSchema.parse(answer.data.data).readable.length === 1;
};

let count = 0;
const addPerson = async (uid = `events-${++count}`) =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${uid}, 'local', 'user', 'Anna Example') RETURNING id`,
  );
const addAccount = async (personId: string) => {
  const account = await serviceAccounts.createOwnOfPerson({ name: "Night script", userId: personId, createdBy: personId });
  if (!account.ok) throw new Error(account.error.message);
  return { type: "service_account" as const, serviceAccountId: account.data.id };
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("the places of events and the account of a person", () => {
  describe.each(Object.entries(places))("%s", (appId, { definitions, type, add, link }) => {
    test("it may read the place while it has access, and not at rest, without access, while it is disabled, and while the person may not sign in", async () => {
      const personId = await addPerson();
      const principal = await addAccount(personId);
      const place = await add(personId);
      const reads = () => mayRead(definitions, appId, type, place.ref, principal);
      const manages = idOf(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${personId}::uuid, 'admin') RETURNING id`);
      await link(place.id, manages, personId);
      expect(await reads(), "without an entry").toBeFalse();

      const entry = await createAccess({
        principal,
        permission: "read",
        resourceAccess: { own: [manages], inherited: null },
        requestedBy: { type: "user", userId: personId },
      });
      if (!entry.ok) throw new Error(entry.error.message);
      await link(place.id, entry.data.id, personId);
      expect(await reads(), "with access").toBeTrue();

      await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${manages}::uuid`;
      expect(await reads(), "at rest").toBeFalse();
      await sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${manages}::uuid`;
      expect(await reads(), "with access again").toBeTrue();

      await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${personId}::uuid`;
      expect(await reads(), "while the person may not sign in").toBeFalse();
      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${personId}::uuid`;
      expect(await reads(), "after the person may sign in again").toBeTrue();

      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${principal.serviceAccountId}::uuid`;
      expect(await reads(), "while the account is disabled").toBeFalse();
      await sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${principal.serviceAccountId}::uuid`;
      expect(await reads(), "after the account is active again").toBeTrue();

      await sql`DELETE FROM auth.access WHERE id = ${entry.data.id}::uuid`;
      expect(await reads(), "after the entry is gone").toBeFalse();
    });
  });

  test("Files and Code share nothing with such an account, so it may read no place of them", async () => {
    const uid = "events-files";
    const personId = await addPerson(uid);
    const person: ResourcePrincipal = { type: "user", userId: personId };
    const principal = await addAccount(personId);
    await using home = await serveHome(personId, uid);
    expect(await mayRead(filesCapabilities, "filesv2", "entry", home.file, person)).toBeTrue();
    expect(await mayRead(filesCapabilities, "filesv2", "entry", home.file, principal)).toBeFalse();
    const codeId = `c_${testShortId(12).toLowerCase()}`;
    await sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title, created_by)
      VALUES (${codeId}, 'person', ${personId}::uuid, 'Report', ${personId}::uuid)`;
    expect(await mayRead(aiCapabilities, "core", "code", codeId, person)).toBeTrue();
    expect(await mayRead(aiCapabilities, "core", "code", codeId, principal)).toBeFalse();
  });

  test("every place that an application names in its events is covered here", async () => {
    const declared = new Set<string>();
    for (const [appId, { events }] of await allDefinitions())
      for (const { place } of Object.values(events ?? {})) if (place) declared.add(`${appId}.${place}`);
    const covered = Object.entries(places).map(([appId, { type }]) => `${appId}.${type}`);
    expect([...declared].sort()).toEqual([...covered, "filesv2.entry", "core.code"].sort());
  });
});
