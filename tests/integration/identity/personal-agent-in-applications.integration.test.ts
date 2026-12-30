// What a personal agent beside the sign-in of its person reaches in the built-in applications: exactly what the person
// reaches alone. An application that asks for the older kind of an account would refuse it, or give it something else.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { contactsCapabilities } from "../../../apps/cloud/services/contacts/src/capabilities";
import { currentCredential, filesSubject, readableStoragePaths } from "../../../apps/cloud/services/filesv2/src/service/machine-access";
import { gridsCapabilities } from "../../../apps/cloud/services/grids/src/capabilities";
import { mailCapabilities } from "../../../apps/cloud/services/mail/src/capabilities";
import { notebooksCapabilities } from "../../../apps/cloud/services/notebooks/src/capabilities";
import { pulseCapabilities } from "../../../apps/cloud/services/pulse/src/capabilities";
import { seedActiveBaseStore } from "../../../apps/cloud/services/pulse/src/service/base-store.test-fixture";
import { settingsFixture } from "../../../apps/cloud/services/pulse/src/store/settings.test-fixture";
import { spacesCapabilities } from "../../../apps/cloud/services/spaces/src/capabilities";
import { newShortId } from "../../../apps/cloud/services/spaces/src/lib/short-id";
import { venueCapabilities } from "../../../apps/cloud/services/venue/src/capabilities";
import { appRegistry } from "../../../packages/cloud/src/_internal/registry";
import { type CapabilityDispatchParams, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import type { CapabilityDefinitions } from "../../../packages/cloud/src/contracts";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { type AuthContext, auth, type RequestAuthority } from "../../../packages/cloud/src/server";
import { serviceAccounts } from "../../../packages/cloud/src/services";
import { delegateSessionToAccount } from "../../../packages/cloud/src/services/identity";
import { createTestAppSession, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { acceptanceProvider } from "../../../scripts/fixtures/code-acceptance-provider";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_in_apps");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

type Grantee = { user: string } | { account: string };
/** The internal id, and the one that people and capabilities use. */
type Place = { id: string; publicId: string };
type Example = {
  definitions: CapabilityDefinitions;
  type: string;
  /** Creates something and gives exactly one person or account "Write" at it. */
  create: (accessId: string) => Promise<Place>;
  /** Queries about one place, and one over everything that the caller may see. */
  reads: (place: Place) => [string, object][];
  list?: [string, object];
  /** A change, with another input for each call. `null`: the application needs more than a database for it. */
  change: { action: string; input: (number: number) => object } | null;
};

const hour = 3_600_000;
const later = (hours: number) => new Date(Date.now() + hours * hour).toISOString();
const EXAMPLES: Record<string, Example> = {
  spaces: {
    definitions: spacesCapabilities,
    type: "spaces.space",
    create: async (accessId) => {
      const publicId = newShortId();
      const [space] = await sql<{ id: string }[]>`
        INSERT INTO spaces.spaces (short_id, name) VALUES (${publicId}, 'Example') RETURNING id`;
      await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024, false)`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${accessId}::uuid)`;
      return { id: space!.id, publicId };
    },
    reads: ({ publicId }) => [["space.read", { id: publicId }]],
    list: ["space.list", {}],
    change: { action: "task.create", input: (number) => ({ title: `Task ${number}` }) },
  },
  notebooks: {
    definitions: notebooksCapabilities,
    type: "notebooks.notebook",
    create: async (accessId) => {
      const publicId = newShortId();
      const [notebook] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.notebooks (short_id, name) VALUES (${publicId}, 'Example') RETURNING id`;
      await sql`INSERT INTO notebooks.notes (short_id, notebook_id, title, position) VALUES (${`N${publicId.slice(1)}`}, ${notebook!.id}::uuid, 'Note', 0)`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook!.id}::uuid, ${accessId}::uuid)`;
      return { id: notebook!.id, publicId };
    },
    reads: ({ publicId }) => [
      ["notebook.read", { id: publicId }],
      ["note.read", { id: `N${publicId.slice(1)}` }],
      ["annotation.list", { noteId: `N${publicId.slice(1)}` }],
    ],
    list: ["notebook.list", {}],
    change: { action: "note.create", input: (number) => ({ content: `# Note ${number}` }) },
  },
  contacts: {
    definitions: contactsCapabilities,
    type: "contacts.book",
    create: async (accessId) => {
      const publicId = newShortId();
      const [book] = await sql<{ id: string }[]>`
        INSERT INTO contacts.books (short_id, name) VALUES (${publicId}, 'Example') RETURNING id`;
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${book!.id}::uuid, ${accessId}::uuid)`;
      return { id: book!.id, publicId };
    },
    reads: ({ publicId }) => [
      ["book.read", { id: publicId }],
      ["contact.list", { bookId: publicId }],
    ],
    list: ["book.list", {}],
    change: { action: "contact.create", input: (number) => ({ label: `Contact ${number}` }) },
  },
  venue: {
    definitions: venueCapabilities,
    type: "venue.venue",
    create: async (accessId) => {
      const publicId = newShortId();
      const [venue] = await sql<{ id: string }[]>`
        INSERT INTO venue.venues (short_id, slug, name, public_enabled) VALUES (${publicId}, ${`example-${publicId.toLowerCase()}`}, 'Example', false) RETURNING id`;
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venue!.id}::uuid, ${accessId}::uuid)`;
      return { id: venue!.id, publicId };
    },
    reads: ({ publicId }) => [["venue.read", { id: publicId }]],
    list: ["venue.list", {}],
    change: {
      action: "assignment.signup_free",
      input: (number) => ({ startsAt: later(number * 2 + 1), endsAt: later(number * 2 + 2) }),
    },
  },
  pulse: {
    definitions: pulseCapabilities,
    type: "pulse.base",
    create: async (accessId) => {
      const publicId = newShortId();
      const [base] = await sql<{ id: string }[]>`INSERT INTO pulse.bases (short_id, name) VALUES (${publicId}, 'Example') RETURNING id`;
      await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${base!.id}::uuid, ${accessId}::uuid)`;
      await seedActiveBaseStore(base!.id);
      return { id: base!.id, publicId };
    },
    reads: ({ publicId }) => [
      ["base.read", { id: publicId }],
      ["source.list", { baseId: publicId }],
    ],
    list: ["base.list", {}],
    change: null,
  },
  grids: {
    definitions: gridsCapabilities,
    type: "grids.base",
    create: async (accessId) => {
      const [base] = await sql<{ id: string }[]>`INSERT INTO grids.bases (name) VALUES ('Example') RETURNING id`;
      await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${base!.id}::uuid, ${accessId}::uuid)`;
      return { id: base!.id, publicId: base!.id };
    },
    reads: ({ publicId }) => [["base.read", { id: publicId }]],
    change: null,
  },
  mail: {
    definitions: mailCapabilities,
    type: "mail.mailbox",
    create: async (accessId) => {
      const publicId = newShortId();
      const [mailbox] = await sql<
        { id: string }[]
      >`INSERT INTO mail.mailboxes (short_id, name) VALUES (${publicId}, 'Example') RETURNING id`;
      await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox!.id}::uuid, ${accessId}::uuid)`;
      return { id: mailbox!.id, publicId };
    },
    reads: ({ publicId }) => [["mailbox.read", { id: publicId }]],
    list: ["mailbox.list", {}],
    change: null,
  },
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("a personal agent in the built-in applications", () => {
  const agents = prepareAgents();
  const providers = Object.fromEntries(
    Object.entries(EXAMPLES).map(([appId, { definitions }]) => [appId, acceptanceProvider(appId, definitions)]),
  );
  let anna = "";
  let bert = "";
  let accountId = "";
  let number = 0;

  const dependencies: NonNullable<CapabilityDispatchParams["dependencies"]> = {
    getCapability: async (appId) => ({
      appId,
      appName: appId,
      appIcon: "ti ti-test-pipe",
      appDescription: "Fixture",
      endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
      manifest: providers[appId]!.manifest,
    }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      return providers[new URL(request.url).hostname.replace(".test", "")]!.fetch(request);
    },
  };
  /** The status and the text of an answer, without what differs between two equal calls. */
  const ask = async (
    authority: RequestAuthority,
    appId: string,
    kind: "queries" | "actions",
    capabilityId: string,
    input: object,
    target?: { type: string; id: string },
  ) => {
    const answer = await dispatchCapability({
      request: new Request("http://core.test/capability", {
        method: "POST",
        headers: kind === "actions" ? { "idempotency-key": crypto.randomUUID() } : {},
      }),
      kind,
      origin: "http",
      appId,
      capabilityId,
      input,
      ...(target ? { target } : {}),
      dependencies,
      authority,
    });
    const { requestId: _requestId, ...body } = await answer.json();
    return { status: answer.status, body };
  };

  let own: RequestAuthority | undefined;
  const signedIn = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
    own = auth.getAuthority(c);
    return c.body(null, 204);
  });
  const ownAuthority = async (cookie: string) => {
    const headers = { cookie, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" };
    expect((await signedIn.request("/", { headers })).status).toBe(204);
    return own!;
  };
  const SIGN_INS = {
    browser: async () => ownAuthority(`session_token=${await createTestSession(anna)}`),
    "mobile app": async () => ownAuthority(`pwa_session=${(await createTestAppSession(anna)).token}`),
  };
  const besides = async (alone: RequestAuthority) => delegateSessionToAccount(alone, (await serviceAccounts.get({ id: accountId }))!);

  const accessFor = async (grantee: Grantee) => {
    const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${"user" in grantee ? grantee.user : null}::uuid, ${"account" in grantee ? grantee.account : null}::uuid, 'write') RETURNING id`;
    return access!.id;
  };
  /** Hers, one that only the account was given, and one of somebody else. */
  const placesOf = async (create: Example["create"]) => ({
    hers: await create(await accessFor({ user: anna })),
    ofAccount: await create(await accessFor({ account: accountId })),
    his: await create(await accessFor({ user: bert })),
  });

  /** Pulse answers only when it has a data store. None of these calls reaches it. */
  let pulseSettings: ReturnType<typeof settingsFixture>;
  beforeAll(async () => {
    pulseSettings = settingsFixture();
    pulseSettings.values["pulse.clickhouse_connection"] = JSON.stringify({
      url: "http://127.0.0.1:1",
      user: "fixture",
      password: "fixture",
    });
    anna = await agents.addPerson("Anna Berger");
    bert = await agents.addPerson("Bert Muster");
    accountId = (await agents.addPersonal(anna, { name: "Gustav", isDefault: true })).accountId;
    for (const id of ["core", ...Object.keys(EXAMPLES)])
      await appRegistry().upsert({
        key: `apps/${id}`,
        value: {
          id,
          name: id,
          icon: "ti ti-test-pipe",
          description: "Fixture",
          baseUrl: `http://${id}.test`,
          routes: [`/api/${id}`, `/app/${id}`],
          access: appAccess.signedIn(),
        },
      });
  });
  afterAll(async () => {
    pulseSettings.restore();
    for (const id of ["core", ...Object.keys(EXAMPLES)]) await appRegistry().delete({ key: `apps/${id}` });
    await agents.cleanUp();
  });

  describe.each(Object.entries(EXAMPLES))("%s", (appId, { type, create, reads, list, change }) => {
    test.each(Object.entries(SIGN_INS))("gets the answers of the person alone (%s)", async (_name, signIn) => {
      const alone = await signIn();
      const beside = await besides(alone);
      const { hers, ofAccount, his } = await placesOf(create);
      for (const [query, input] of reads(hers)) {
        const answer = await ask(alone, appId, "queries", query, input);
        expect(answer.status, `${query} ${JSON.stringify(answer.body)}`).toBe(200);
        expect(await ask(beside, appId, "queries", query, input), query).toEqual(answer);
      }
      for (const place of [ofAccount, his])
        for (const [query, input] of reads(place)) {
          const answer = await ask(alone, appId, "queries", query, input);
          expect([403, 404], query).toContain(answer.status);
          expect(await ask(beside, appId, "queries", query, input), query).toEqual(answer);
        }
      if (list) {
        const answer = await ask(alone, appId, "queries", ...list);
        expect(answer.status).toBe(200);
        expect(JSON.stringify(answer.body)).toContain(hers.publicId);
        for (const { publicId } of [ofAccount, his]) expect(JSON.stringify(answer.body)).not.toContain(publicId);
        expect(await ask(beside, appId, "queries", ...list)).toEqual(answer);
      }
      if (!change) return;
      for (const [place, allowed] of [
        [hers, true],
        [ofAccount, false],
        [his, false],
      ] as const)
        for (const authority of [alone, beside]) {
          const { status, body } = await ask(authority, appId, "actions", change.action, change.input(++number), {
            type,
            id: place.publicId,
          });
          if (allowed) expect(status, JSON.stringify(body)).toBe(200);
          else expect([403, 404]).toContain(status);
        }
    });
  });

  test("files: a storage is open for the agent as for its person, and an ended agent is refused", async () => {
    const createStorage = async (accessId: string): Promise<Place> => {
      const key = crypto.randomUUID();
      const [base] = await sql<{ id: string }[]>`INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path)
        VALUES ('cloud', 'users', ${key}::uuid, ${key}, 'cloud', ${`users/${key}`}) RETURNING id`;
      await sql`INSERT INTO filesv2.storage_access (base_id, path, access_id) VALUES (${base!.id}::uuid, '', ${accessId}::uuid)`;
      return { id: base!.id, publicId: base!.id };
    };
    const { hers, ofAccount, his } = await placesOf(createStorage);
    const paths = [hers, ofAccount, his].map(({ id }) => ({ id, bindingId: id, path: "report.txt" }));
    const alone = await SIGN_INS.browser();
    const agent = await agents.addPersonal(anna);
    const { actor } = delegateSessionToAccount(alone, (await serviceAccounts.get({ id: agent.accountId }))!);
    if (actor.kind !== "service_account") throw new Error("Missing agent");
    expect(filesSubject(actor)).toMatchObject({ type: "user", userId: anna });
    expect([...(await readableStoragePaths(alone.actor, paths))]).toEqual([hers.id]);
    expect([...(await readableStoragePaths(actor, paths))]).toEqual([hers.id]);
    // The same account for somebody else, and for nobody.
    const other = { ...actor.delegatedUser!, id: bert };
    for (const delegatedUser of [other, null]) await expect(currentCredential({ ...actor, delegatedUser })).rejects.toThrow();
    expect((await currentCredential(actor)).id).toBe(agent.accountId);
    await sql`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`;
    await expect(currentCredential(actor)).rejects.toThrow();
  });
});
