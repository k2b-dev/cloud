// Every built-in application takes the account of a shared agent as it takes an account of the organization: over its own
// routes, by a person who manages both the object and the agent. An application that asked for the older kind of an account
// would refuse it, or hide the entry afterward. Somebody who manages only the object can give access by the exact ID of the
// account, which changes nothing at the agent.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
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
import { agentAccess, managesAgentSql } from "../../../packages/cloud/src/ai/agents/agent-access";
import { listAgentGrants } from "../../../packages/cloud/src/ai/agents/agent-grants";
import { readAgentProfile } from "../../../packages/cloud/src/ai/agents/agent-profile";
import { chatAccess } from "../../../packages/cloud/src/ai/agents/chat-access";
import { addChat, inBrowser } from "../../../packages/cloud/src/ai/agents/chat-access.test-fixture";
import type { Agent } from "../../../packages/cloud/src/ai/agents/contracts";
import { deleteSharedAgent, renameAgent } from "../../../packages/cloud/src/ai/agents/shared-agents";
import { aiSkillsRoutes } from "../../../packages/cloud/src/ai/skills-routes";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import { AccessEntrySchema } from "../../../packages/cloud/src/contracts";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { objectForTakeover } from "../../../packages/cloud/src/services/object-service-account-grants";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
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
  serviceAccountOwner: true,
  serviceAccountAccess: true,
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
/** The routes of an application. Each one types its own, and here only the address counts. */
type Api = { request: (address: string, init: RequestInit) => Response | Promise<Response> };
type App = {
  api: Api;
  /** Creates something that the person behind `accessId` manages, and gives the path of its entries. */
  create: (accessId: string, ask: Ask) => Promise<string>;
  /** The lowest and the highest level that the application offers such an account. */
  lowest: Level;
  highest: Level;
  /** The body that gives access, if it is not the one that most applications take. */
  give?: (principal: { type: "service_account"; serviceAccountId: string }, level: Level | { permission: "admin" }) => object;
  /** How a level changes, if the application has no change of one entry. `null`: there is one level. */
  change?: "gives again" | null;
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
      return `/venues/${shortId}/access`;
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
  /** Manages every agent that the test does not give to somebody else. */
  let anna: { id: string; cookie: string };
  /** Manages no agent. */
  let ben: { id: string; cookie: string };
  /** Pulse answers only when it has a data store. None of these calls reaches it. */
  let pulseSettings: ReturnType<typeof settingsFixture>;

  const askOf =
    (api: Api, { cookie }: { cookie: string }): Ask =>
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
  const addPerson = async (name: string) => {
    const id = await agents.addPerson(name);
    return { id, cookie: `session_token=${await createTestSession(id)}` };
  };
  const addAgent = (name: string, manager = anna) =>
    agents.addTeam({ name, grants: [{ principal: { type: "user", userId: manager.id }, level: "admin" }] });
  const endAgent = async ({ shortId }: Agent) => {
    // Only Core ends an agent.
    const core = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
    try {
      const ended = await deleteSharedAgent({ shortId }, { authority: await inBrowser(anna.id) });
      if (!ended.ok) throw new Error(ended.error.message);
    } finally {
      core.mockRestore();
    }
  };

  beforeAll(async () => {
    pulseSettings = settingsFixture();
    pulseSettings.values["pulse.clickhouse_connection"] = JSON.stringify({
      url: "http://127.0.0.1:1",
      user: "fixture",
      password: "fixture",
    });
    anna = await addPerson("Anna Berger");
    ben = await addPerson("Ben Muster");
    // Files lets only administrators give access to a storage on a server and to a template.
    await sql`UPDATE auth.users SET admin = true WHERE id IN (${anna.id}::uuid, ${ben.id}::uuid)`;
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

  describe.each(Object.entries(APPS))("%s", (appId, { api, create, lowest, highest, change, give }) => {
    type AnyLevel = Level | { permission: "admin" };
    /** Something new that this person manages, and how they change its access. */
    const objectOf = async (person: { id: string; cookie: string }) => {
      const ask = askOf(api, person);
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${person.id}::uuid, 'admin') RETURNING id`;
      const path = await create(access!.id, ask);
      /** The entry of the account as somebody reads it who opens the dialog now. */
      const entryOf = async (agent: Agent) => {
        const { status, body } = await ask("GET", path);
        expect(status, JSON.stringify(body)).toBe(200);
        const entries = List.parse(body).filter(({ principal }) => principal.serviceAccountId === agent.accountId);
        expect(entries.length).toBeLessThanOrEqual(1);
        return entries[0];
      };
      const add = (agent: Agent, level: AnyLevel) => {
        const principal = { type: "service_account" as const, serviceAccountId: agent.accountId };
        return ask("POST", path, give ? give(principal, level) : { principal, ...level });
      };
      return {
        entryOf,
        add,
        setLevel: async (agent: Agent, level: AnyLevel) => {
          if (change === "gives again") return add(agent, level);
          const entry = (await entryOf(agent))!;
          return ask("PATCH", `${path}/${entry.id ?? entry.accessId}`, level);
        },
        remove: async (agent: Agent) => {
          const entry = (await entryOf(agent))!;
          return ask("DELETE", `${path}/${entry.id ?? entry.accessId}`);
        },
      };
    };
    const ok = (answer: Awaited<ReturnType<Ask>>) => expect([200, 201], JSON.stringify(answer.body)).toContain(answer.status);

    test("gives it every level but Manage, shows it by name as an agent, and forgets it with the agent", async () => {
      const { entryOf, add, setLevel, remove } = await objectOf(anna);
      const shown = (agent: Agent, { permission, scope }: Level) => ({
        displayName: agent.name,
        permission,
        serviceAccountOwner: "organization",
        serviceAccountDescription: "Agent",
        serviceAccountManagedByApp: true,
        // Mail names the scope only when it is not the whole mailbox.
        ...(scope === "assigned" ? { scope } : {}),
      });

      const team = await addAgent(`Lost and found ${appId}`);
      ok(await add(team, lowest));
      if (appId === "chat") ok(await setLevel(team, lowest));
      expect(await entryOf(team)).toMatchObject(shown(team, lowest));
      if (change !== null) {
        ok(await setLevel(team, highest));
        expect(await entryOf(team)).toMatchObject(shown(team, highest));
        // Past the dialog, which does not offer it. The entry stays as it was.
        const manage = await setLevel(team, { permission: "admin" });
        expect(manage.status, JSON.stringify(manage.body)).toBe(400);
        expect(await entryOf(team)).toMatchObject(shown(team, highest));
      }
      ok(await remove(team));
      expect(await entryOf(team)).toBeUndefined();

      // Straight to the highest level, and "Manage" as the first one.
      const second = await addAgent(`Front desk ${appId}`);
      if (appId !== "chat" && change !== null) {
        const manage = await add(second, { permission: "admin" });
        expect(manage.status, JSON.stringify(manage.body)).toBe(400);
        expect(await entryOf(second)).toBeUndefined();
      }
      ok(await add(second, highest));
      expect(await entryOf(second)).toBeDefined();
      await endAgent(second);
      expect(await entryOf(second)).toBeUndefined();
    }, 30_000);

    test("takes it by its exact ID from somebody who does not manage the agent, and no refusal names it", async () => {
      const { entryOf, add, setLevel } = await objectOf(ben);
      const agent = await addAgent(`Lost and found ${appId}`);
      const expectRefusal = ({ status, body }: Awaited<ReturnType<Ask>>) => {
        expect(status, JSON.stringify(body)).toBe(400);
        for (const secret of [agent.name, agent.shortId]) expect(JSON.stringify(body)).not.toContain(secret);
      };
      if (appId !== "chat" && change !== null) expectRefusal(await add(agent, { permission: "admin" }));
      expect(await entryOf(agent)).toBeUndefined();
      ok(await add(agent, lowest));
      expect(await entryOf(agent)).toBeDefined();
      if (change !== null) expectRefusal(await setLevel(agent, { permission: "admin" }));
    }, 30_000);
  });

  test("access that somebody else gives the account opens nothing at the agent, and nothing at the object for its manager", async () => {
    // Neither is an administrator, who can open every notebook.
    const [clara, david] = [await addPerson("Clara Muster"), await addPerson("David Muster")];
    const agent = await addAgent("Lost and found", david);
    const chatId = await addChat({ agentId: agent.id });
    const notebook = newShortId();
    const [created] = await sql<{ id: string; access_id: string }[]>`
      WITH held AS (INSERT INTO auth.access (user_id, permission) VALUES (${clara.id}::uuid, 'admin') RETURNING id),
        notebook AS (INSERT INTO notebooks.notebooks (short_id, name) VALUES (${notebook}, 'Example') RETURNING id)
      SELECT notebook.id, held.id AS access_id FROM notebook, held`;
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${created!.id}::uuid, ${created!.access_id}::uuid)`;

    /** Everything that the person gets of the agent: its level, its data, a chat with it, its entries, and it in their lists. */
    const atAgent = async (person: { id: string; cookie: string }) => {
      const authority = await inBrowser(person.id);
      const search = askOf(new Hono().route("/accounts", createAccountsEntitiesRoutes()), person);
      return {
        level: (await agentAccess(authority, agent.id)).level,
        profile: await readAgentProfile(agent.shortId, { authority, origin: "http" }),
        chat: (await chatAccess(authority, chatId)).level,
        entries: await listAgentGrants({ shortId: agent.shortId }, { authority }),
        managed: (await sql<{ id: string }[]>`SELECT agent.id FROM ai.agents agent WHERE ${managesAgentSql(authority)}`).map(
          ({ id }) => id,
        ),
        found: (await search("GET", "/accounts/entities?kinds=service_account&per_page=100")).body,
      };
    };
    const atNotebook = async (person: { cookie: string }) => {
      const ask = askOf(notebooksApi, person);
      return { open: await ask("GET", `/${notebook}`), access: await ask("GET", `/${notebook}/access`), list: await ask("GET", "/") };
    };
    const before = { agent: await atAgent(clara), notebook: await atNotebook(david) };
    expect(before.agent).toMatchObject({
      level: "none",
      profile: null,
      chat: "none",
      entries: { ok: false, error: { status: 404 } },
      managed: [],
    });
    expect(JSON.stringify(before.agent)).not.toContain(agent.accountId);
    for (const answer of [before.notebook.open, before.notebook.access]) expect([403, 404]).toContain(answer.status);
    expect(before.notebook.list.status).toBe(200);
    expect(JSON.stringify(before.notebook.list.body)).not.toContain(notebook);

    const principal = { type: "service_account", serviceAccountId: agent.accountId };
    const given = await askOf(notebooksApi, clara)("POST", `/${notebook}/access`, { principal, permission: "write" });
    expect(given.status, JSON.stringify(given.body)).toBe(200);
    expect(JSON.stringify((await atNotebook(clara)).access.body)).toContain(agent.accountId);
    expect({ agent: await atAgent(clara), notebook: await atNotebook(david) }).toEqual(before);
    const claras = { authority: await inBrowser(clara.id) };
    expect(await renameAgent({ shortId: agent.shortId, name: "Example", revision: agent.revision }, claras)).toMatchObject({
      ok: false,
      error: { status: 404 },
    });
    // The same questions find all of it for the one who does manage the agent.
    const manager = await atAgent(david);
    expect(manager).toMatchObject({ level: "manage", profile: { id: agent.shortId }, chat: "manage", entries: { ok: true } });
    expect(manager.managed).toContain(agent.id);
    expect(JSON.stringify(manager.found)).toContain(agent.accountId);
  });

  test("the example app gives it every level but Manage, and forgets it with the agent", async () => {
    await prepareBedAccess(sql, "greenhouse", ["bed-1"]);
    const { grants } = bedServiceAccounts("greenhouse");
    if (!grants) throw new Error("The example app keeps grants of its own");
    // Cloud asks who manages the bed before it hands one out. Nobody asks here.
    const bed = objectForTakeover({ id: "bed-1", ref: { type: "greenhouse.bed", id: "bed-1" } });
    const agent = await addAgent("Gardener");
    const serviceAccountId = agent.accountId;
    const give = (level: "read" | "write" | "admin") => sql.begin((tx) => grants.write(tx, bed, { serviceAccountId, level }));
    const levels = () => sql.begin((tx) => grants.read(tx, bed, [serviceAccountId]));
    for (const level of ["read", "write"] as const) {
      expect((await give(level)).ok).toBe(true);
      expect(await levels()).toEqual([{ serviceAccountId, level }]);
    }
    expect(await give("admin")).toMatchObject({ ok: false, error: { status: 400 } });
    expect(await levels()).toEqual([{ serviceAccountId, level: "write" }]);
    expect((await sql.begin((tx) => grants.remove(tx, bed, serviceAccountId))).ok).toBe(true);
    expect(await levels()).toEqual([]);
    expect((await give("read")).ok).toBe(true);
    await endAgent(agent);
    expect(await levels()).toEqual([]);
  });
});
