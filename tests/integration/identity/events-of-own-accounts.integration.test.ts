// The account that a person created for themselves, and the events of every application: it gets an event while it has
// access to the place of the event, and none while that access is at rest, after it has ended, and while the person may not
// sign in.

import { afterAll, describe, expect, test } from "bun:test";
import { chatCapabilities } from "../../../apps/cloud/services/chat/src/capabilities";
import { contactsCapabilities } from "../../../apps/cloud/services/contacts/src/capabilities";
import { aiCapabilities } from "../../../apps/cloud/services/core/src/capabilities";
import { filesCapabilities } from "../../../apps/cloud/services/filesv2/src/capabilities";
import { gridsCapabilities } from "../../../apps/cloud/services/grids/src/capabilities";
import { mailCapabilities } from "../../../apps/cloud/services/mail/src/capabilities";
import { notebooksCapabilities } from "../../../apps/cloud/services/notebooks/src/capabilities";
import { spacesCapabilities } from "../../../apps/cloud/services/spaces/src/capabilities";
import { compileCapabilities, invokeCompiledCapability } from "../../../packages/cloud/src/_internal/capabilities";
import type { CapabilityDefinitions, ResourcePrincipal } from "../../../packages/cloud/src/contracts/capabilities";
import { ResourceReadableDataSchema } from "../../../packages/cloud/src/contracts/capabilities";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createAccess } from "../../../packages/cloud/src/server";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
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
const addPerson = async () =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`events-${++count}`}, 'local', 'user', 'Anna Example') RETURNING id`,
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
)("the events of an application and the account of a person", () => {
  describe.each(Object.entries(places))("%s", (appId, { definitions, type, add, link }) => {
    test("it gets an event while it has access, and none at rest, without access, and while the person may not sign in", async () => {
      const personId = await addPerson();
      const principal = await addAccount(personId);
      const place = await add(personId);
      const gets = () => mayRead(definitions, appId, type, place.ref, principal);
      const manages = idOf(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${personId}::uuid, 'admin') RETURNING id`);
      await link(place.id, manages, personId);
      expect(await gets(), "without an entry").toBeFalse();

      const entry = await createAccess({
        principal,
        permission: "read",
        resourceAccess: { own: [manages], inherited: null },
        requestedBy: { type: "user", userId: personId },
      });
      if (!entry.ok) throw new Error(entry.error.message);
      await link(place.id, entry.data.id, personId);
      expect(await gets(), "with access").toBeTrue();

      await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${manages}::uuid`;
      expect(await gets(), "at rest").toBeFalse();
      await sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${manages}::uuid`;
      expect(await gets(), "with access again").toBeTrue();

      await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${personId}::uuid`;
      expect(await gets(), "while the person may not sign in").toBeFalse();
      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${personId}::uuid`;
      expect(await gets(), "after the person may sign in again").toBeTrue();

      await sql`DELETE FROM auth.access WHERE id = ${entry.data.id}::uuid`;
      expect(await gets(), "after the entry is gone").toBeFalse();
    });
  });

  test("Files and Code share nothing with such an account, so it gets no event of them", async () => {
    const personId = await addPerson();
    const principal = await addAccount(personId);
    expect(await mayRead(filesCapabilities, "filesv2", "entry", "n:missing", principal)).toBeFalse();
    const codeId = `c_${testShortId(12).toLowerCase()}`;
    await sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title, created_by)
      VALUES (${codeId}, 'person', ${personId}::uuid, 'Report', ${personId}::uuid)`;
    expect(await mayRead(aiCapabilities, "core", "code", codeId, { type: "user", userId: personId })).toBeTrue();
    expect(await mayRead(aiCapabilities, "core", "code", codeId, principal)).toBeFalse();
  });

  test("every application with events at a place is covered", () => {
    const all: Record<string, CapabilityDefinitions> = { filesv2: filesCapabilities, core: aiCapabilities };
    for (const [appId, { definitions }] of Object.entries(places)) all[appId] = definitions;
    const types = Object.entries(all).map(([appId, { events }]) => [
      appId,
      [...new Set(Object.values(events ?? {}).map(({ place }) => place))],
    ]);
    expect(Object.fromEntries(types)).toEqual({
      ...Object.fromEntries(Object.entries(places).map(([appId, { type }]) => [appId, [type]])),
      filesv2: ["entry"],
      core: ["code"],
    });
  });
});
