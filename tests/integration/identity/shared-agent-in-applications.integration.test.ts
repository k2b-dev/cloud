// Every built-in application takes the account of a shared agent as it takes an account of the organization: over its own
// routes, by a person who manages both the object and the agent. An application that asked for the older kind of an account
// would refuse it, or hide the entry afterward.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import chatApi from "../../../apps/cloud/services/chat/src/api";
import contactsApi from "../../../apps/cloud/services/contacts/src/api";
import filesApi from "../../../apps/cloud/services/files/src/api";
import serverStorageApi from "../../../apps/cloud/services/filesv2/src/api";
import gridsApi from "../../../apps/cloud/services/grids/src/api";
import mailApi from "../../../apps/cloud/services/mail/src/api";
import notebooksApi from "../../../apps/cloud/services/notebooks/src/api";
import pulseApi from "../../../apps/cloud/services/pulse/src/api";
import { seedActiveBaseStore } from "../../../apps/cloud/services/pulse/src/service/base-store.test-fixture";
import { settingsFixture } from "../../../apps/cloud/services/pulse/src/store/settings.test-fixture";
import spacesApi from "../../../apps/cloud/services/spaces/src/api";
import { newShortId } from "../../../apps/cloud/services/spaces/src/lib/short-id";
import venueApi from "../../../apps/cloud/services/venue/src/api";
import { appRegistry } from "../../../packages/cloud/src/_internal/registry";
import type { Agent } from "../../../packages/cloud/src/ai/agents/contracts";
import { deleteSharedAgent } from "../../../packages/cloud/src/ai/agents/shared-agents";
import { aiSkillsRoutes } from "../../../packages/cloud/src/ai/skills-routes";
import { AccessEntrySchema } from "../../../packages/cloud/src/contracts";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { bedServiceAccounts, prepareBedAccess } from "../../fixtures/example-app/bed-access";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("shared_agent_in_apps");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

type Level = { permission: "read" | "write"; scope?: "mailbox" | "assigned" };
/** What an application answers about an entry. Chat and Files have a few more fields, and Chat names the id differently. */
const Entry = AccessEntrySchema.pick({
  displayName: true,
  permission: true,
  serviceAccountKind: true,
  serviceAccountDescription: true,
  serviceAccountManagedByApp: true,
}).extend({
  id: z.string().optional(),
  accessId: z.string().optional(),
  scope: z.enum(["mailbox", "assigned"]).optional(),
  principal: z.object({ type: z.string(), serviceAccountId: z.string().optional() }),
});
const Entries = z.array(Entry);
const List = z.union([
  Entries,
  z.object({ entries: Entries }).transform(({ entries }) => entries),
  z.object({ items: Entries }).transform(({ items }) => items),
  z.object({ access: Entries }).transform(({ access }) => access),
]);

type Ask = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
type App = {
  api: Hono;
  /** Creates something that the person behind `accessId` manages, and gives the path of its entries. */
  create: (accessId: string, ask: Ask) => Promise<string>;
  /** The lowest and the highest level that the application offers such an account. */
  lowest: Level;
  highest: Level;
  /** The body that gives access, if it is not the one that most applications take. */
  give?: (principal: { type: "service_account"; serviceAccountId: string }, level: Level | { permission: "admin" }) => object;
  /** How a level changes, if the application has no change of one entry. `null`: there is one level. */
  change?: "gives again" | null;
  /** The answer to "Manage" past the dialog. */
  refused?: number;
};

const Created = z.object({ id: z.string() });
const READ_WRITE = { lowest: { permission: "read" }, highest: { permission: "write" } } as const;
const APPS: Record<string, App> = {
  files: {
    api: filesApi,
    create: async (_accessId, ask) => `/storages/${Created.parse((await ask("POST", "/storages", { name: "Example" })).body).id}/access`,
    ...READ_WRITE,
  },
  "files: a storage on a server": {
    api: serverStorageApi,
    create: async () => {
      const key = crypto.randomUUID();
      const [base] = await sql<{ id: string }[]>`INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path)
        VALUES ('cloud', 'users', ${key}::uuid, 'Example', 'fixture', ${key}) RETURNING id`;
      await sql`INSERT INTO filesv2.machine_storage (base_id, owner_id, owner_kind, owner_name, server_url)
        VALUES (${base!.id}::uuid, ${key}::uuid, 'agent', 'Example', 'https://filegate.example.test')`;
      return `/admin/machine-storage/${base!.id}/grants`;
    },
    ...READ_WRITE,
    change: "gives again",
    refused: 400,
  },
  "files: a template": {
    api: serverStorageApi,
    create: async () => {
      const [template] = await sql<{ id: string }[]>`INSERT INTO filesv2.templates (name, description, filename, bytes, size, created_by)
        SELECT 'Example', '', 'example.md', ${Buffer.from("example")}, 7, id FROM auth.users LIMIT 1 RETURNING id`;
      return `/templates/admin/${template!.id}/grants`;
    },
    lowest: { permission: "read" },
    highest: { permission: "read" },
    give: (principal) => ({ principal }),
    change: null,
  },
  mail: {
    api: mailApi,
    create: async (accessId) => {
      const shortId = newShortId();
      const [mailbox] = await sql<
        { id: string }[]
      >`INSERT INTO mail.mailboxes (short_id, name) VALUES (${shortId}, 'Example') RETURNING id`;
      await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox!.id}::uuid, ${accessId}::uuid)`;
      return `/mailboxes/${shortId}/access`;
    },
    lowest: { permission: "read", scope: "assigned" },
    highest: { permission: "write", scope: "mailbox" },
  },
  notebooks: {
    api: notebooksApi,
    create: async (accessId) => {
      const shortId = newShortId();
      const [notebook] = await sql<
        { id: string }[]
      >`INSERT INTO notebooks.notebooks (short_id, name) VALUES (${shortId}, 'Example') RETURNING id`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook!.id}::uuid, ${accessId}::uuid)`;
      return `/${shortId}/access`;
    },
    ...READ_WRITE,
  },
  spaces: {
    api: spacesApi,
    create: async (accessId) => {
      const shortId = newShortId();
      const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name) VALUES (${shortId}, 'Example') RETURNING id`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${accessId}::uuid)`;
      return `/${shortId}/access`;
    },
    ...READ_WRITE,
  },
  grids: {
    api: gridsApi,
    create: async (accessId) => {
      const [base] = await sql<{ id: string }[]>`INSERT INTO grids.bases (name) VALUES ('Example') RETURNING id`;
      await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${base!.id}::uuid, ${accessId}::uuid)`;
      return `/bases/${base!.id}/access`;
    },
    ...READ_WRITE,
  },
  contacts: {
    api: contactsApi,
    create: async (accessId) => {
      const shortId = newShortId();
      const [book] = await sql<{ id: string }[]>`INSERT INTO contacts.books (short_id, name) VALUES (${shortId}, 'Example') RETURNING id`;
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${book!.id}::uuid, ${accessId}::uuid)`;
      return `/books/${shortId}/access`;
    },
    ...READ_WRITE,
  },
  pulse: {
    api: pulseApi,
    create: async (accessId) => {
      const shortId = newShortId();
      const [base] = await sql<{ id: string }[]>`INSERT INTO pulse.bases (short_id, name) VALUES (${shortId}, 'Example') RETURNING id`;
      await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${base!.id}::uuid, ${accessId}::uuid)`;
      await seedActiveBaseStore(base!.id);
      return `/bases/${shortId}/access`;
    },
    ...READ_WRITE,
  },
  venue: {
    api: venueApi,
    create: async (accessId) => {
      const shortId = newShortId();
      const [venue] = await sql<{ id: string }[]>`INSERT INTO venue.venues (short_id, slug, name, public_enabled)
        VALUES (${shortId}, ${`example-${shortId.toLowerCase()}`}, 'Example', false) RETURNING id`;
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venue!.id}::uuid, ${accessId}::uuid)`;
      return `/${shortId}/access`;
    },
    ...READ_WRITE,
  },
  chat: {
    api: chatApi,
    create: async (_accessId, ask) => {
      const { body } = await ask("POST", "/conversations", { name: "Example" });
      return `/conversations/${z.object({ conversation: Created }).parse(body).conversation.id}/members`;
    },
    ...READ_WRITE,
    // A chat adds its members with "Use" and changes the level afterward.
    give: (principal) => ({ members: [principal] }),
  },
  skills: {
    api: new Hono().route("/skills", aiSkillsRoutes),
    create: async (_accessId, ask) => {
      const skill = { name: `example-${crypto.randomUUID()}`, description: "Example", instructions: "Example" };
      return `/skills/${z.object({ skill: Created }).parse((await ask("POST", "/skills", skill)).body).skill.id}/access`;
    },
    ...READ_WRITE,
  },
};
const APP_IDS = ["core", "chat", "contacts", "files", "filesv2", "grids", "mail", "notebooks", "pulse", "spaces", "venue"];

suiteFor(
  "database",
  "valkey",
  "nats",
)("the account of a shared agent in the built-in applications", () => {
  const agents = prepareAgents();
  let anna: string;
  let cookie: string;
  /** Pulse answers only when it has a data store. None of these calls reaches it. */
  let pulseSettings: ReturnType<typeof settingsFixture>;

  const askOf =
    (api: Hono): Ask =>
    async (method, path, body) => {
      const answer = await api.request(`https://cloud.example.test${path}`, {
        method,
        headers: {
          cookie,
          origin: "https://cloud.example.test",
          "sec-fetch-mode": "cors",
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": uniqueCallerAddress(),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await answer.text();
      return { status: answer.status, body: text ? JSON.parse(text) : null };
    };
  const addAgent = (name: string) => agents.addTeam({ name, grants: [{ principal: { type: "user", userId: anna }, level: "admin" }] });
  const endAgent = async ({ shortId }: Agent) => {
    const user = await loadCurrentUser({ userId: anna });
    if (!user) throw new Error("Missing person");
    const authority = {
      actor: { kind: "user" as const, user },
      accessSubject: { type: "user" as const, userId: anna },
      credentialKind: "session" as const,
      scopes: [],
    };
    const ended = await deleteSharedAgent({ shortId }, { authority });
    if (!ended.ok) throw new Error(ended.error.message);
  };

  beforeAll(async () => {
    pulseSettings = settingsFixture();
    pulseSettings.values["pulse.clickhouse_connection"] = JSON.stringify({
      url: "http://127.0.0.1:1",
      user: "fixture",
      password: "fixture",
    });
    anna = await agents.addPerson("Anna Berger");
    // Files gives access to a storage on a server and to a template only to administrators.
    await sql`UPDATE auth.users SET admin = true WHERE id = ${anna}::uuid`;
    cookie = `session_token=${await createTestSession(anna)}`;
    for (const id of APP_IDS)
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
  }, 60_000);
  afterAll(async () => {
    pulseSettings.restore();
    for (const id of APP_IDS) await appRegistry().delete({ key: `apps/${id}` });
    await agents.cleanUp();
  });

  describe.each(Object.entries(APPS))("%s", (appId, { api, create, lowest, highest, change, refused = 403, give }) => {
    test("gives it every level but Manage, shows it by name as an agent, and forgets it with the agent", async () => {
      const ask = askOf(api);
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${anna}::uuid, 'admin') RETURNING id`;
      const path = await create(access!.id, ask);
      const ok = async (method: string, route: string, body?: unknown) => {
        const answer = await ask(method, route, body);
        expect([200, 201], `${method} ${JSON.stringify(answer.body)}`).toContain(answer.status);
      };
      /** The entry of the account as somebody reads it who opens the dialog now. */
      const entryOf = async (agent: Agent) => {
        const { status, body } = await ask("GET", path);
        expect(status, JSON.stringify(body)).toBe(200);
        const entries = List.parse(body).filter(({ principal }) => principal.serviceAccountId === agent.accountId);
        expect(entries.length).toBeLessThanOrEqual(1);
        return entries[0];
      };
      const shown = (agent: Agent, { permission, scope }: Level) => ({
        displayName: agent.name,
        permission,
        serviceAccountKind: "agent",
        serviceAccountDescription: "Agent",
        serviceAccountManagedByApp: true,
        // Mail names the scope only when it is not the whole mailbox.
        ...(scope === "assigned" ? { scope } : {}),
      });
      const bodyFor = (agent: Agent, level: Level | { permission: "admin" }) => {
        const principal = { type: "service_account" as const, serviceAccountId: agent.accountId };
        return give ? give(principal, level) : { principal, ...level };
      };
      const setLevel = async (agent: Agent, level: Level | { permission: "admin" }) => {
        if (change === "gives again") return ask("POST", path, bodyFor(agent, level));
        const entry = (await entryOf(agent))!;
        return ask("PATCH", `${path}/${entry.id ?? entry.accessId}`, level);
      };

      const team = await addAgent(`Lost and found ${appId}`);
      await ok("POST", path, bodyFor(team, lowest));
      if (appId === "chat") expect((await setLevel(team, lowest)).status).toBe(200);
      expect(await entryOf(team)).toMatchObject(shown(team, lowest));
      if (change !== null) {
        const raised = await setLevel(team, highest);
        expect(raised.status, JSON.stringify(raised.body)).toBe(200);
        expect(await entryOf(team)).toMatchObject(shown(team, highest));
        // Past the dialog, which does not offer it. The entry stays as it was.
        const manage = await setLevel(team, { permission: "admin" });
        expect(manage.status, JSON.stringify(manage.body)).toBe(refused);
        expect(await entryOf(team)).toMatchObject(shown(team, highest));
      }
      const entry = (await entryOf(team))!;
      await ok("DELETE", `${path}/${entry.id ?? entry.accessId}`);
      expect(await entryOf(team)).toBeUndefined();

      // Straight to the highest level, and "Manage" as the first one.
      const second = await addAgent(`Front desk ${appId}`);
      if (appId !== "chat" && change !== null) {
        const manage = await ask("POST", path, bodyFor(second, { permission: "admin" }));
        expect(manage.status, JSON.stringify(manage.body)).toBe(refused);
        expect(await entryOf(second)).toBeUndefined();
      }
      await ok("POST", path, bodyFor(second, highest));
      expect(await entryOf(second)).toBeDefined();
      await endAgent(second);
      expect(await entryOf(second)).toBeUndefined();
    }, 30_000);
  });

  test("the example app gives it every level but Manage, and forgets it with the agent", async () => {
    await prepareBedAccess(sql, "greenhouse", ["bed-1"]);
    const { grants } = bedServiceAccounts("greenhouse");
    const bed = { id: "bed-1", ref: { type: "greenhouse.bed", id: "bed-1" } };
    const agent = await addAgent("Gardener");
    const serviceAccountId = agent.accountId;
    const give = (level: "read" | "write" | "admin") => sql.begin((tx) => grants.write(tx, bed, { serviceAccountId, level }));
    const levels = () => sql.begin((tx) => grants.read(tx, bed, [serviceAccountId]));
    for (const level of ["read", "write"] as const) {
      expect((await give(level)).ok).toBe(true);
      expect(await levels()).toEqual([{ serviceAccountId, level }]);
    }
    expect(await give("admin")).toMatchObject({ ok: false, error: { code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT", status: 403 } });
    expect(await levels()).toEqual([{ serviceAccountId, level: "write" }]);
    expect((await sql.begin((tx) => grants.remove(tx, bed, serviceAccountId))).ok).toBe(true);
    expect(await levels()).toEqual([]);
    expect((await give("read")).ok).toBe(true);
    await endAgent(agent);
    expect(await levels()).toEqual([]);
  });
});
