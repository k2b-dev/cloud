// An event names the service account that caused it, and never a person: the example app in processes of its own, behind
// the capability routes of Core, with the real outbox, the real broker and every way to sign in.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { aiCapabilities } from "../../../apps/cloud/services/core/src/capabilities";
import oauthRoutes from "../../../apps/cloud/services/oauth/src/oauth";
import * as clients from "../../../apps/cloud/services/oauth/src/service/clients";
import * as refreshTokens from "../../../apps/cloud/services/oauth/src/service/refresh-tokens";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import { createAdminIdentityRoutes } from "../../../packages/cloud/src/api/admin-identity";
import { createCapabilityRoutes } from "../../../packages/cloud/src/api/capabilities";
import { type AppEventEnvelope, AppEventEnvelopeSchema } from "../../../packages/cloud/src/contracts/app-events";
import type { CapabilityExecutionContext } from "../../../packages/cloud/src/contracts/capabilities";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import { resolveDisplayNames } from "../../../packages/cloud/src/server/services/access-display";
import { serviceAccountCredentials, serviceAccounts } from "../../../packages/cloud/src/services";
import { startAppEventBroker } from "../../../packages/cloud/src/services/app-events";
import {
  createTestAppSession,
  createTestBrowserSignIn,
  createTestSession,
} from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { type RunningExampleApp, startExampleApp } from "../../fixtures/example-app";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("event_service_account");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

/** Who acts: the headers of the sign-in, and the service account that an event has to name. */
type Caller = { headers: Record<string, string>; account: string | null };
type StoredEvent = { envelope: AppEventEnvelope; account: string | null; state: string };

suiteFor(
  "database",
  "valkey",
  "nats",
)("the service account of an event", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  let greenhouse: RunningExampleApp;
  let orchard: RunningExampleApp;
  let bare: RunningExampleApp;
  let core: ReturnType<typeof Bun.serve>;
  let stopBroker: (() => Promise<void>) | undefined;
  let identityOrigin: string | undefined;
  let count = 0;

  beforeAll(async () => {
    // Core as the apps reach it: its capability routes in front of the identity routes that the preload started.
    identityOrigin = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    const routes = new Hono().route("/api", createCapabilityRoutes()).all("*", (c) => {
      const { pathname, search } = new URL(c.req.url);
      return fetch(new Request(`${identityOrigin}${pathname}${search}`, c.req.raw));
    });
    core = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 60,
      fetch: (request) => withRequestSql(request, () => routes.fetch(request)),
    });
    process.env.CLOUD_CORE_INTERNAL_ORIGIN = core.url.origin;
    stopBroker = await startAppEventBroker();
    [greenhouse, orchard, bare] = await Promise.all([startExampleApp("full"), startExampleApp("full"), startExampleApp("bare")]);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([greenhouse, orchard, bare].map((app) => app?.stop()));
    await stopBroker?.();
    await core?.stop(true);
    if (identityOrigin) process.env.CLOUD_CORE_INTERNAL_ORIGIN = identityOrigin;
  }, 30_000);

  const person = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`event-${name}-${++count}`}, 'local', 'user', ${name}) RETURNING id`;
    return row!.id;
  };
  const fromBrowser = { "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" };
  const signIn = {
    browser: async (): Promise<Caller> => ({
      headers: { cookie: `session_token=${await createTestSession(await person("Anna Berger"))}`, ...fromBrowser },
      account: null,
    }),
    phone: async (): Promise<Caller> => ({
      headers: { cookie: `pwa_session=${(await createTestAppSession(await person("Anna Berger"))).token}`, ...fromBrowser },
      account: null,
    }),
    "OAuth program": async (): Promise<Caller> => {
      const client = await clients.getByClientId({ clientId: "cloud-cli" });
      const refresh = await refreshTokens.reserve({
        userId: await person("Anna Berger"),
        authEpoch: 0,
        client: client!,
        scopes: ["openid", "read", "write", "admin"],
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${refresh.familyId}::uuid`;
      const answer = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: "cloud-cli", refresh_token: refresh.refreshToken }),
      });
      const { access_token } = z.object({ access_token: z.string() }).parse(await answer.json());
      return { headers: { authorization: `Bearer ${access_token}` }, account: null };
    },
    "account with rights of its own": async (): Promise<Caller> => {
      const account = await serviceAccounts.createStandalone({ name: `Watering robot ${++count}` });
      if (!account.ok) throw new Error(account.error.message);
      const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Key", scopes: null });
      if (!key.ok) throw new Error(key.error.message);
      return { headers: { authorization: `Bearer ${key.data.token}` }, account: account.data.id };
    },
    "account with the rights of its person": async (): Promise<Caller> => {
      const userId = await person("Anna Berger");
      const key = await serviceAccountCredentials.createUserApiToken({
        user: (await loadCurrentUser({ userId }))!,
        browserSignIn: await createTestBrowserSignIn(userId),
        name: "Laptop",
      });
      if (!key.ok) throw new Error(key.error.message);
      return { headers: { authorization: `Bearer ${key.data.token}` }, account: key.data.credential.serviceAccountId };
    },
  };

  const Answer = z.object({ requestId: z.string().nullable() });
  /** Asks a route of the app and returns the ID that the app saw. */
  const ask = async (app: RunningExampleApp, caller: Caller, path: string, requestId: string | null) => {
    const answer = await fetch(`${app.baseUrl}/api/${app.id}${path}`, {
      method: "POST",
      headers: {
        ...caller.headers,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(requestId === null ? {} : { "x-request-id": requestId }),
      },
    });
    expect(answer.status, await answer.clone().text()).toBe(200);
    return Answer.parse(await answer.json()).requestId;
  };
  const throughCore = async (app: RunningExampleApp, caller: Caller, capability: string, requestId: string) => {
    const answer = await fetch(`${core.url.origin}/api/capabilities/v1/actions/${app.id}/${capability}`, {
      method: "POST",
      headers: {
        ...caller.headers,
        "content-type": "application/json",
        "x-forwarded-for": uniqueCallerAddress(),
        "idempotency-key": crypto.randomUUID(),
        "x-request-id": requestId,
      },
      body: JSON.stringify({ input: { id: "plant-basil" } }),
    });
    expect(answer.status, await answer.clone().text()).toBe(200);
  };
  /** The events of an app that Core has stored, once `expected` of them name a request that starts with `requestId`. */
  const eventsOf = async (app: RunningExampleApp, requestId: string, expected = 1): Promise<StoredEvent[]> => {
    for (;;) {
      const rows = await sql<{ envelope: unknown; service_account_id: string | null; state: string }[]>`
        SELECT envelope, service_account_id, state FROM events.app_events
        WHERE source = ${app.id} AND starts_with(envelope->'cause'->>'requestId', ${requestId}) ORDER BY received_at, id`;
      if (rows.length >= expected)
        return rows.map(({ envelope, service_account_id, state }) => ({
          envelope: AppEventEnvelopeSchema.parse(envelope),
          account: service_account_id,
          state,
        }));
      await Bun.sleep(20);
    }
  };
  const newId = () => `req-${crypto.randomUUID()}`;
  const accounts = (events: StoredEvent[]) => events.map(({ account }) => account);

  const ways = {
    "an ordinary route": async (caller: Caller, requestId: string) => {
      await ask(greenhouse, caller, "/plants/plant-basil/water", requestId);
      return greenhouse;
    },
    "a capability": async (caller: Caller, requestId: string) => {
      await throughCore(greenhouse, caller, "plant.water", requestId);
      return greenhouse;
    },
    "a call from one app to another": async (caller: Caller, requestId: string) => {
      await ask(greenhouse, caller, `/plants/plant-basil/water-at/${orchard.id}`, requestId);
      return orchard;
    },
  };
  describe.each(Object.keys(signIn) as (keyof typeof signIn)[])("%s", (kind) => {
    test.each(Object.keys(ways) as (keyof typeof ways)[])(
      "%s",
      async (way) => {
        const caller = await signIn[kind]();
        const requestId = newId();
        const [event, ...more] = await eventsOf(await ways[way](caller, requestId), requestId);
        expect(more).toEqual([]);
        expect(event).toMatchObject({ account: caller.account, state: "accepted" });
        // The ID of a person's request stays as the person sent it. The stored event never contains the account itself.
        if (caller.account === null) expect(event!.envelope.cause).toEqual({ requestId });
        else expect(event!.envelope.cause).toEqual({ requestId: expect.stringMatching(new RegExp(`^${requestId}~sa-[\\w-]{11}$`)) });
      },
      20_000,
    );
  });

  test("an app that names no request, and a request without an ID, name nobody", async () => {
    const robot = await signIn["account with rights of its own"]();
    await ask(bare, robot, "/plants/plant-basil/water", newId());
    expect(await ask(greenhouse, robot, "/plants/plant-fern/water", null)).toBeNull();
    for (const [app, plant] of [
      [bare, "plant-basil"],
      [greenhouse, "plant-fern"],
    ] as const) {
      const stored = async () => sql<{ envelope: object; service_account_id: string | null }[]>`
        SELECT envelope, service_account_id FROM events.app_events
        WHERE source = ${app.id} AND envelope->'subject'->>'id' = ${plant} AND NOT envelope ? 'cause'`;
      let rows = await stored();
      while (rows.length === 0) {
        await Bun.sleep(20);
        rows = await stored();
      }
      expect(rows.map((row) => row.service_account_id)).toEqual([null]);
    }
  }, 20_000);

  describe("a change of Anna, reported in a request of a service account", () => {
    test.each([
      ["noted and reported later", "note"],
      ["work that goes on after the answer", "finish-later"],
    ])(
      "%s",
      async (_name, path) => {
        const [anna, robot] = [await signIn.browser(), await signIn["account with rights of its own"]()];
        const [first, second] = [newId(), newId()];
        // Once with an ID of its own, and once with the very ID that Anna's request had.
        for (const [annas, robots] of [
          [first, newId()],
          [second, second],
        ] as const) {
          expect(await ask(greenhouse, anna, `/plants/plant-tomato/${path}`, annas)).toBe(annas);
          expect(await ask(greenhouse, robot, "/report", robots)).not.toBe(annas);
          const events = await eventsOf(greenhouse, annas);
          expect(events.map(({ envelope, account }) => [envelope.cause, account])).toEqual([[{ requestId: annas }, null]]);
        }
      },
      20_000,
    );

    test("the other way round, and between two accounts with the same ID", async () => {
      const [anna, robot, other] = [
        await signIn.browser(),
        await signIn["account with rights of its own"](),
        await signIn["account with the rights of its person"](),
      ];
      const [first, second] = [newId(), newId()];
      const seen = await ask(greenhouse, robot, "/plants/plant-tomato/note", first);
      expect(await ask(greenhouse, anna, "/report", first)).toBe(first);
      expect(accounts(await eventsOf(greenhouse, seen!))).toEqual([null]);
      const robots = await ask(greenhouse, robot, "/plants/plant-tomato/note", second);
      expect(await ask(greenhouse, other, "/report", second)).not.toBe(robots);
      expect(accounts(await eventsOf(greenhouse, robots!))).toEqual([null]);
    }, 20_000);
  });

  test("nobody can send the ID that a request of an account had", async () => {
    const [anna, robot, other] = [
      await signIn.browser(),
      await signIn["account with rights of its own"](),
      await signIn["account with the rights of its person"](),
    ];
    const sent = newId();
    const robots = (await ask(greenhouse, robot, "/plants/plant-tomato/note", sent))!;
    expect(robots).not.toBe(sent);
    // Cloud takes the mark off, also a second one, and gives each request its own.
    expect(await ask(greenhouse, anna, "/plants/plant-tomato/note", robots)).toBe(sent);
    expect(await ask(greenhouse, anna, "/plants/plant-tomato/note", `${robots}${robots.slice(sent.length)}`)).toBe(sent);
    const others = await ask(greenhouse, other, "/plants/plant-tomato/note", robots);
    expect(others).toStartWith(`${sent}~sa-`);
    expect(others).not.toBe(robots);
    // The same call sent again keeps its ID, so an app recognizes it.
    expect(await ask(greenhouse, robot, "/plants/plant-tomato/note", sent)).toBe(robots);
    await ask(greenhouse, robot, "/report", newId());
  }, 20_000);

  test("requests at the same time never mix up their accounts, also when their transactions wait for each other", async () => {
    const callers = [
      await signIn["account with rights of its own"](),
      await signIn["account with the rights of its person"](),
      await signIn.browser(),
      await signIn["account with rights of its own"](),
    ];
    // All of them have the same ID. The test holds the lock that every change of the greenhouse needs.
    const requestId = newId();
    let running: Promise<unknown>[] = [];
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM greenhouse_beds WHERE app_id = ${greenhouse.id} FOR UPDATE`;
      running = callers.map((caller) => ask(greenhouse, caller, "/plants/plant-basil/water", requestId));
      const failed = Promise.race(running).then(() => {
        throw new Error("A change did not wait");
      });
      const allWait = async () => {
        for (;;) {
          const [row] = await sql<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (row!.waiting >= callers.length) return;
          await Bun.sleep(10);
        }
      };
      failed.catch(() => {});
      await Promise.race([allWait(), failed]);
    });
    await Promise.all(running);
    const events = await eventsOf(greenhouse, requestId, callers.length);
    expect(accounts(events).sort()).toEqual(callers.map(({ account }) => account).sort());
    // Each ID belongs to one account, and the one without a mark to the person.
    expect(new Set(events.map(({ envelope }) => envelope.cause!.requestId)).size).toBe(callers.length);
    expect(events.find(({ account }) => account === null)?.envelope.cause).toEqual({ requestId });
  }, 20_000);

  test("whoever reads an event cannot turn its account into the person behind it", async () => {
    const annaId = await person("Anna Berger");
    const [anna] = await sql<{ uid: string }[]>`SELECT uid FROM auth.users WHERE id = ${annaId}::uuid`;
    const key = await serviceAccountCredentials.createUserApiToken({
      user: (await loadCurrentUser({ userId: annaId }))!,
      browserSignIn: await createTestBrowserSignIn(annaId),
      name: "Laptop",
    });
    if (!key.ok) throw new Error(key.error.message);
    const own = await serviceAccounts.createOwnOfPerson({ name: "Watering robot", userId: annaId });
    if (!own.ok) throw new Error(own.error.message);
    // An account with all rights of its person, and one of a person with rights of its own.
    const ids = [key.data.credential.serviceAccountId, own.data.id];

    const bertId = await person("Bert Muster");
    const cookie = `session_token=${await createTestSession(bertId)}`;
    const robot = await signIn["account with rights of its own"]();
    const routes = new Hono()
      .route("/api/accounts", createAccountsEntitiesRoutes())
      .route("/api/admin/identity", createAdminIdentityRoutes());
    const answers: string[] = [];
    const look = async (headers: Record<string, string>, path: string) => {
      const answer = await routes.request(`http://core.test/api${path}`, {
        headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() },
      });
      answers.push(await answer.text());
      return answer.status;
    };
    for (const id of ids) {
      for (const headers of [{ cookie, ...fromBrowser }, robot.headers]) {
        for (const filter of ["", "&service_account_kinds=user_delegated", "&service_account_owner=organization"])
          await look(headers, `/accounts/entities?kinds=service_account&service_account_ids=${id}${filter}`);
        for (const path of [`/service-accounts/${id}`, `/service-accounts/${id}/avatar`, `/service-accounts/${id}/api-keys`])
          expect([401, 403]).toContain(await look(headers, `/admin/identity${path}`));
      }
    }
    // Code and every other program: only a person may search the directory, and nobody searches it by the ID of an account.
    const codeAccount = await serviceAccounts.get({ id: (await insertCodeAccount("demo.item:event-reader")).id });
    const search = async (caller: Pick<CapabilityExecutionContext, "actor" | "accessSubject" | "authority">, query: string) =>
      aiCapabilities.queries["entities.search"].run(
        { query, limit: 100 },
        {
          ...caller,
          user: null,
          origin: "http",
          via: null,
          requestId: "req-1",
          locale: "en",
          signal: new AbortController().signal,
        },
      );
    const subject = { type: "service_account" as const, serviceAccountId: codeAccount!.id };
    const code = {
      actor: { kind: "service_account" as const, serviceAccount: codeAccount!, delegatedUser: null, scopes: [] },
      accessSubject: subject,
    };
    const bertUser = (await loadCurrentUser({ userId: bertId }))!;
    const bert = { actor: { kind: "user" as const, user: bertUser }, accessSubject: { type: "user" as const, userId: bertId } };
    for (const id of ids) {
      const byCode = await search({ ...code, authority: { ...code, credentialKind: "invocation", scopes: [] } }, id);
      expect(byCode).toMatchObject({ ok: false, error: { status: 403 } });
      const byBert = await search({ ...bert, authority: { ...bert, credentialKind: "session", scopes: [] } }, id);
      expect(byBert).toMatchObject({ ok: true, data: { data: [] } });
      answers.push(JSON.stringify([byCode, byBert]));
    }
    // What Cloud shows for the account wherever it is a member: its own name.
    const shown = await resolveDisplayNames(
      ids.map((serviceAccountId) => ({ principal: { type: "service_account" as const, serviceAccountId } })),
    );
    expect(shown.map(({ displayName }) => displayName)).toEqual(["Laptop", "Watering robot"]);
    answers.push(JSON.stringify(shown));
    for (const answer of answers) for (const trace of [annaId, anna!.uid, "Anna", "Berger"]) expect(answer).not.toContain(trace);
  }, 20_000);
});
