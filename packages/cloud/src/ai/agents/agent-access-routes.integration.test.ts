import { afterAll, beforeAll, expect, test } from "bun:test";
import type { TransactionSQL } from "bun";
import { Hono } from "hono";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { AccessEntrySchema, type Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { serviceAccounts } from "../../services/service-accounts";
import { createTestAppSession, createTestSession } from "../../services/session/session.test-fixture";
import { useTestSettings } from "../../services/settings/settings.test-fixture";
import { aiRoutes } from "../routes";
import { prepareAgents } from "./agents.test-fixture";
import type { Agent } from "./contracts";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_access_routes");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database.drop();
  }, 60_000);
}
await import("../../../../../scripts/fixtures/authorization-preload");

const ORIGIN = "https://cloud.example.test";
/** As people read it. The id of an entry is a short one, as in the access of a Skill. */
const Entry = AccessEntrySchema.extend({ id: z.string() });
const List = z.object({ access: z.array(Entry), revision: z.string() });
const Added = z.object({ access: Entry, revision: z.string() });

/** The access dialog of a shared agent asks Core over these routes, with the sign-in of the person who opens it. */
suiteFor(
  "database",
  "valkey",
  "nats",
)("the routes for the access to a shared agent", () => {
  useTestSettings({ "app.url": ORIGIN });
  const agents = prepareAgents();
  const core = new Hono().route("/api/ai", aiRoutes);
  let anna: string;
  let ben: string;
  let clara: string;
  let administrator: string;
  let program: string;
  let browser: Record<string, string>;
  /** Nobody changes these. A test that changes an agent takes one of its own from `addTeam()`. */
  let team: Agent;
  let desk: Agent;
  let gustav: Agent;

  const sessionOf = async (userId: string) => ({ cookie: `session_token=${await createTestSession(userId)}` });
  const call = async (headers: Record<string, string>, method: string, path: string, body?: unknown, locale = "en") => {
    const answer = await core.request(`/api/ai/agents/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-cloud-locale": locale,
        "x-forwarded-for": uniqueCallerAddress(),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: answer.status, body: await answer.json() };
  };
  const read = async (agent: Agent, locale?: string) => {
    const { status, body } = await call(browser, "GET", `${agent.shortId}/access`, undefined, locale);
    expect(status).toBe(200);
    return List.parse(body);
  };
  const person = (userId: string): Principal => ({ type: "user", userId });
  const grants = () => [
    { principal: person(anna), level: "admin" as const },
    { principal: person(ben), level: "read" as const },
  ];
  const addTeam = () => agents.addTeam({ name: "Lost and found", grants: grants() });
  /** Who has which level. Entries from the same moment have no order, so this is sorted. */
  const levels = (access: z.infer<typeof Entry>[]) => access.map(({ displayName, permission }) => `${displayName} ${permission}`).sort();
  /** Holds a row in a transaction of its own while `run` asks. */
  const whileHeld = async <T>(lock: (tx: TransactionSQL) => Promise<unknown>, run: () => Promise<T>): Promise<T> => {
    const held = Promise.withResolvers<void>();
    const end = Promise.withResolvers<void>();
    const other = sql.begin(async (tx) => {
      await lock(tx);
      held.resolve();
      await end.promise;
    });
    await held.promise;
    try {
      return await run();
    } finally {
      end.resolve();
      await other;
    }
  };

  beforeAll(async () => {
    anna = await agents.addPerson("Anna Berger");
    ben = await agents.addPerson("Ben Muster");
    clara = await agents.addPerson("Clara Muster");
    administrator = await agents.addPerson("David Muster");
    await sql`UPDATE auth.users SET admin = true WHERE id = ${administrator}::uuid`;
    browser = await sessionOf(anna);
    const account = await serviceAccounts.createStandalone({ name: "Example program" });
    if (!account.ok) throw new Error(account.error.message);
    program = account.data.id;
    team = await addTeam();
    desk = await agents.addPrivateChats({ name: "Front desk", grants: grants() });
    gustav = await agents.addPersonal(anna, { name: "Gustav" });
  }, 60_000);
  afterAll(() => agents.cleanUp());

  test("a manager reads, gives, changes and takes access, and each answer names the state that the next change starts from", async () => {
    const agent = await addTeam();
    const start = await read(agent);
    expect(levels(start.access)).toEqual(["Anna Berger admin", "Ben Muster read"]);

    const given = await call(browser, "POST", `${agent.shortId}/access`, {
      principal: { type: "service_account", serviceAccountId: program },
      permission: "read",
      expectedRevision: start.revision,
    });
    expect(given.status).toBe(201);
    const { access: entry, revision } = Added.parse(given.body);
    expect(entry).toMatchObject({ displayName: "Example program", permission: "read", serviceAccountOwner: "organization" });
    expect(revision).not.toBe(start.revision);

    const benEntry = start.access.find(({ displayName }) => displayName === "Ben Muster")!;
    const raised = await call(browser, "PATCH", `${agent.shortId}/access/${benEntry.id}`, {
      permission: "admin",
      expectedRevision: revision,
    });
    expect(raised).toMatchObject({ status: 200, body: { updated: true } });
    const taken = await call(browser, "DELETE", `${agent.shortId}/access/${entry.id}?expectedRevision=${raised.body.revision}`);
    expect(taken).toMatchObject({ status: 200, body: { deleted: true } });
    const end = await read(agent);
    expect(end.revision).toBe(taken.body.revision);
    expect(levels(end.access)).toEqual(["Anna Berger admin", "Ben Muster admin"]);
  });

  test("one recipient has one entry, however the request writes the ID", async () => {
    const agent = await addTeam();
    // With letters, so that an ID in capitals is always another text.
    const ids = {
      person: "c1a7a000-0000-4000-8000-00000000000a",
      group: "c1a7a000-0000-4000-8000-00000000000b",
      account: "c1a7a000-0000-4000-8000-00000000000c",
    };
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${ids.person}::uuid, 'example-recipient', 'local', 'user', 'Clara Example')`;
    await sql`INSERT INTO auth.groups (id, cn, name, provider) VALUES (${ids.group}::uuid, 'example-archive', 'example-archive', 'local')`;
    await sql`INSERT INTO auth.service_accounts (id, name, kind, account_access)
      VALUES (${ids.account}::uuid, 'Example archive program', 'agent', 'own')`;
    const recipients = (write: (id: string) => string): Principal[] => [
      person(write(ids.person)),
      { type: "group", groupId: write(ids.group) },
      { type: "service_account", serviceAccountId: write(ids.account) },
    ];
    const capitals = recipients((id) => id.toUpperCase());
    // Nobody names the state that the change starts from, so only the recipient tells that the entry is there.
    const give = (principal: Principal) => call(browser, "POST", `${agent.shortId}/access`, { principal, permission: "read" });
    for (const [index, principal] of recipients((id) => id).entries()) {
      expect(capitals[index]).not.toEqual(principal);
      expect(await give(capitals[index]!), principal.type).toMatchObject({ status: 201, body: { access: { principal } } });
      const after = await read(agent);
      for (const again of [capitals[index]!, principal])
        expect(await give(again), principal.type).toMatchObject({
          status: 409,
          body: { message: expect.stringContaining("already has access") },
        });
      expect(await read(agent)).toEqual(after);
    }
    expect((await read(agent)).access).toHaveLength(5);
  });

  test("a second window with an older state changes nothing and reads why", async () => {
    const agent = await addTeam();
    const old = await read(agent);
    const entry = old.access.find(({ displayName }) => displayName === "Ben Muster")!;
    const first = await call(browser, "POST", `${agent.shortId}/access`, {
      principal: person(clara),
      permission: "read",
      expectedRevision: old.revision,
    });
    expect(first.status).toBe(201);
    const before = await read(agent);
    for (const [method, path, body] of [
      ["POST", "", { principal: { type: "authenticated" }, permission: "read", expectedRevision: old.revision }],
      ["PATCH", `/${entry.id}`, { permission: "admin", expectedRevision: old.revision }],
      ["DELETE", `/${entry.id}?expectedRevision=${old.revision}`, undefined],
    ] as const) {
      const late = await call(browser, method, `${agent.shortId}/access${path}`, body, "de");
      expect(late, method).toMatchObject({
        status: 409,
        body: { code: "CONFLICT", message: expect.stringContaining("Jemand anderes hat den Zugriff auf diesen Agenten geändert") },
      });
    }
    expect(await read(agent)).toEqual(before);
  });

  test("the last manager stays, and every refused recipient gets a sentence in the language of the person", async () => {
    const { access } = await read(desk);
    const own = access.find(({ displayName }) => displayName === "Anna Berger")!;
    const account: Principal = { type: "service_account", serviceAccountId: program };
    const key = await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: anna });
    if (!key.ok) throw new Error(key.error.message);
    const ownKey: Principal = { type: "service_account", serviceAccountId: key.data.id };
    const unknown: Principal = { type: "service_account", serviceAccountId: crypto.randomUUID() };
    // Somebody takes these away after the dialog has offered them.
    const stopped = await serviceAccounts.createStandalone({ name: "Stopped program" });
    if (!stopped.ok) throw new Error(stopped.error.message);
    const stoppedAccount: Principal = { type: "service_account", serviceAccountId: stopped.data.id };
    expect((await serviceAccounts.setStatus({ id: stopped.data.id, status: "disabled" })).ok).toBe(true);
    const gonePerson = person(await agents.addPerson("Clara Gone"));
    if (gonePerson.type === "user") await sql`DELETE FROM auth.users WHERE id = ${gonePerson.userId}::uuid`;
    const [former] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
      VALUES ('example-former', 'example-former', 'local') RETURNING id`;
    const goneGroup: Principal = { type: "group", groupId: former!.id };
    await sql`DELETE FROM auth.groups WHERE id = ${former!.id}::uuid`;
    const entry = `${desk.shortId}/access/${own.id}`;
    const add = (agent: Agent, principal: Principal, permission: string) =>
      ["POST", `${agent.shortId}/access`, { principal, permission }] as const;
    for (const [request, status, english, german] of [
      [["PATCH", entry, { permission: "read" }], 409, "Manage", "Verwalten"],
      [["DELETE", entry, undefined], 409, "Manage", "Verwalten"],
      [add(team, { type: "public" }, "read"), 400, "An agent cannot be public", "Ein Agent kann nicht öffentlich sein"],
      [add(team, { type: "authenticated" }, "admin"), 400, "All signed-in people can use", "Alle angemeldeten Personen können"],
      [add(team, account, "admin"), 400, "A service account can use", "Ein Dienstkonto kann einen Agenten nutzen"],
      [add(desk, account, "read"), 400, "only people can use it", "nur Personen nutzen, kein Dienstkonto"],
      [add(team, unknown, "read"), 403, "This service account cannot be added", "Dieses Dienstkonto lässt sich nicht hinzufügen"],
      [add(team, stoppedAccount, "read"), 403, "it is disabled", "es ist deaktiviert"],
      [add(team, gonePerson, "read"), 404, "This person does not exist any more", "Diese Person gibt es nicht mehr"],
      [add(team, goneGroup, "read"), 404, "This group does not exist any more", "Diese Gruppe gibt es nicht mehr"],
      [add(team, ownKey, "read"), 403, "can do everything you can do", "kann alles, was du kannst"],
      [add(team, person(ben), "read"), 409, "already has access", "hat schon Zugriff"],
    ] as const)
      for (const [locale, text] of [
        ["en", english],
        ["de", german],
      ]) {
        const [method, path, body] = request;
        expect(await call(browser, method, path, body, locale), `${method} ${text}`).toMatchObject({
          status,
          body: { message: expect.stringContaining(text!) },
        });
      }
    expect(await read(desk)).toMatchObject({ access });
    // "Edit" is no level of an agent.
    expect((await call(browser, "POST", `${team.shortId}/access`, { principal: person(clara), permission: "write" })).status).toBe(400);
  });

  test("only a person who manages the agent gets an answer, and for strangers it does not exist", async () => {
    const keys = await personalApiKeys(anna, browser.cookie!.replace("session_token=", ""));
    const requests = (shortId: string, entry: string) =>
      [
        ["GET", `${shortId}/access`, undefined],
        ["POST", `${shortId}/access`, { principal: person(clara), permission: "admin" }],
        ["PATCH", `${shortId}/access/${entry}`, { permission: "admin" }],
        ["DELETE", `${shortId}/access/${entry}`, undefined],
      ] as const;
    const before = await read(team);
    const entry = before.access.find(({ displayName }) => displayName === "Ben Muster")!.id;
    const [stranger, user] = [await sessionOf(administrator), await sessionOf(ben)];
    for (const [index, [method, path, body]] of requests(team.shortId, entry).entries()) {
      const [missing] = [requests("222222", entry)[index]!];
      const unknown = await call(browser, missing[0], missing[1], missing[2]);
      expect(unknown, method).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
      // The stranger is an administrator, who does not manage the agent either.
      expect(await call(stranger, method, path, body), method).toEqual(unknown);
      expect(await call(user, method, path, body), method).toMatchObject({
        status: 403,
        body: { message: expect.stringContaining("manages") },
      });
      for (const key of [keys.full, keys.write]) expect((await call(key, method, path, body)).status, `${method} with a key`).toBe(403);
      // The agent of a person has no such routes, for its person neither.
      const own = requests(gustav.shortId, entry)[index]!;
      expect(await call(browser, own[0], own[1], own[2]), method).toEqual(unknown);
    }
    expect((await call({}, "GET", `${team.shortId}/access`)).status).toBe(401);
    expect(await read(team)).toEqual(before);
    // The app on the phone is the person.
    const phone = { cookie: `pwa_session=${(await createTestAppSession(anna)).token}` };
    expect((await call(phone, "GET", `${team.shortId}/access`)).status).toBe(200);
  });

  test("the agent of another agent is one in its list, with its name and the word Agent", async () => {
    const agent = await addTeam();
    const given = await call(browser, "POST", `${agent.shortId}/access`, {
      principal: { type: "service_account", serviceAccountId: desk.accountId },
      permission: "read",
    });
    expect(given.status).toBe(201);
    for (const locale of ["en", "de"])
      expect((await read(agent, locale)).access).toContainEqual(
        expect.objectContaining({
          displayName: "Front desk",
          serviceAccountOwner: "organization",
          serviceAccountAccess: "own",
          serviceAccountDescription: "Agent",
          serviceAccountManagedByApp: true,
        }),
      );
  });

  test("a dialog opens while somebody else changes the agent, and a change that meets another one can be tried again", async () => {
    const agent = await addTeam();
    const before = await read(agent);
    expect(
      await whileHeld(
        (tx) => tx`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
        () => read(agent),
      ),
    ).toEqual(before);

    const add = () => call(browser, "POST", `${agent.shortId}/access`, { principal: person(clara), permission: "read" }, "de");
    expect(await whileHeld((tx) => tx`SELECT 1 FROM auth.users WHERE id = ${clara}::uuid FOR UPDATE`, add)).toEqual({
      status: 409,
      body: { code: "CONFLICT", message: "Jemand anderes ändert gerade Zugriffe. Versuch es noch einmal.", retryable: true },
    });
    expect(await read(agent)).toEqual(before);
    expect((await add()).status).toBe(201);
  });

  test("a stranger learns nothing from a change that is running", async () => {
    const agent = await addTeam();
    const stranger = await sessionOf(administrator);
    const entry = (await read(agent)).access.find(({ displayName }) => displayName === "Ben Muster")!.id;
    const requests = (shortId: string) =>
      [
        ["POST", `${shortId}/access`, { principal: person(clara), permission: "read" }],
        ["PATCH", `${shortId}/access/${entry}`, { permission: "admin" }],
        ["DELETE", `${shortId}/access/${entry}`, undefined],
      ] as const;
    const before = await read(agent);
    // What a change locks: the agent, the recipient of a new entry, and the person of the entry that it changes.
    for (const [held, lock] of Object.entries({
      agent: (tx: TransactionSQL) => tx`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
      people: (tx: TransactionSQL) => tx`SELECT 1 FROM auth.users WHERE id IN (${clara}::uuid, ${ben}::uuid) FOR UPDATE`,
    }))
      await whileHeld(lock, async () => {
        for (const [index, [method, path, body]] of requests(agent.shortId).entries()) {
          const [, missing] = requests("222222")[index]!;
          const unknown = await call(stranger, method, missing, body);
          expect(unknown, `${method}, ${held}`).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
          expect(await call(stranger, method, path, body), `${method}, ${held}`).toEqual(unknown);
        }
        // The situation is real: the same request of a manager meets the lock.
        if (held === "people")
          for (const [method, path, body] of requests(agent.shortId))
            expect(await call(browser, method, path, body), method).toMatchObject({ status: 409, body: { retryable: true } });
      });
    expect(await read(agent)).toEqual(before);
  });
});
