import { spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CloudResourceRef } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import {
  isCodeAccount,
  oauthTokens,
  type ServiceAccount,
  serviceAccountCredentials,
  serviceAccounts,
  toPgTextArray,
} from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { objectServiceAccountsHttp } from "../../../../../scripts/fixtures/object-service-accounts-http";
import { asCore, initializeTestPlatform } from "../../../../../scripts/fixtures/platform";
import pulseApi from "./api";
import { pulseCapabilities } from "./capabilities";
import { app } from "./config";
import { newShortId } from "./lib/short-id";
import { migrate } from "./migrate";
import { withAuthority } from "./service/access.test-fixture";
import { capabilityScope } from "./service/access-control";
import { createBaseLifecycle } from "./service/base-lifecycle";
import { baseNav } from "./service/base-nav";
import { sqlAdmission } from "./service/sql-admission";
import { adminFixtureIdentity } from "./store/admin-identity.test-fixture";
import { baseStore } from "./store/base-store";
import { cleanupFixtureBase, fixtureBase, fixtureConnection, fixtureStore, installFixtureStore } from "./store/base-store.test-fixture";
import { settingsFixture } from "./store/settings.test-fixture";
import { quoteIdentifier } from "./store/validation";

/** People, bases with data and every sort of service account, asked and shared with the way people and programs do it. */
export type Level = "read" | "write" | "admin";
export type Ask = (path: string, method?: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
export type Person = { id: string; name: string; api: Ask };
export type Base = Awaited<ReturnType<typeof fixtureBase>> & {
  name: string;
  /** Stands in every measurement, source, alert rule and event of this base, and nowhere else. */
  mark: string;
  sourceId: string;
  source: string;
  alert: string;
};
export type Sort =
  | "owner"
  | "own"
  | "of a base"
  | "of a source"
  | "of an object in another app"
  | "of the organization"
  | "Code"
  | "of an app";
export type Program = {
  account: ServiceAccount;
  /** Null for Code. It has no key, so it only reaches capabilities. */
  api: Ask | null;
  /** What `api` signs in with. */
  token: string | null;
  run: (
    kind: "queries" | "actions",
    name: string,
    input: unknown,
    call?: { target?: CloudResourceRef; idempotencyKey?: string },
  ) => Promise<{ ok: boolean; status: number; text: string; data: any }>;
  /** The status of the review that people see before they approve the action. */
  review: (action: string, input: unknown, target?: CloudResourceRef) => Promise<number>;
  /** The bases in the sidebar of a page. */
  nav: () => Promise<string>;
};

export const must = <T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
};

/** Mounted as in the running application, whose outer router answers what the routes throw. */
export const router = new Hono<AuthContext>()
  .route("/", objectServiceAccountsHttp(app.meta, pulseCapabilities))
  .route("/api/pulse", pulseApi);

/** The address of the accounts of an object, as the section and `cld service-accounts` call it. */
export const accountsAt = (type: "base" | "source", shortId: string) => `/_cloud/service-accounts/${type}/${shortId}`;

export const askWith =
  (credential: Record<string, string>): Ask =>
  async (path, method = "GET", body, headers) =>
    router.request(`/api/pulse${path}`, {
      method,
      headers: {
        ...credential,
        ...headers,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

export const accountWorld = () => {
  const people: string[] = [];
  const groups: string[] = [];
  const bases: Base[] = [];
  const accounts: string[] = [];
  const keys = new Map<string, string>();
  const signedIn = new Map<string, { account: ServiceAccount; scopes: string[] }>();
  const store = fixtureStore();
  let restore = () => {};

  /** `clickhouse: false` for tests that only need the bases in PostgreSQL. */
  const open = async ({ clickhouse = true } = {}) => {
    await initializeTestPlatform("pulse");
    const settings = settingsFixture();
    settings.values["pulse.clickhouse_connection"] = clickhouse
      ? JSON.stringify(fixtureConnection())
      : JSON.stringify({ url: "http://127.0.0.1:1", user: "fixture", password: "fixture" });
    if (clickhouse) await installFixtureStore();
    else await migrate();
    // Queries and incoming data go to the databases of this test.
    const original = { ...baseStore };
    Object.assign(baseStore, store);
    const verify = oauthTokens.verifyAccessToken;
    const oauth = spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async (token, audience) => {
      const known = signedIn.get(token);
      return known
        ? {
            kind: "service_account",
            payload: {},
            serviceAccount: known.account,
            oauthClientId: "test-client",
            delegatedUser: null,
            scopes: known.scopes,
          }
        : verify(token, audience);
    });
    restore = () => {
      oauth.mockRestore();
      Object.assign(baseStore, original);
      settings.restore();
    };
    return settings;
  };

  const addPerson = async (name: string, admin = false): Promise<Person> => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
      VALUES (${id}::uuid, ${`${name.toLowerCase()}-${id}`}, 'local', 'user', ${name}, ${admin})`;
    people.push(id);
    return { id, name, api: askWith({ cookie: `session_token=${await createTestSession(id)}` }) };
  };

  /** A group with this person as its only member. */
  const addGroup = async (member: Person) => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.groups (id, provider, name, cn) VALUES (${id}::uuid, 'local', ${id}, ${id})`;
    groups.push(id);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member.id}::uuid, ${id}::uuid)`;
    return id;
  };

  /**
   * A base with one source, one measurement, one alert rule and one entry in the history of the source. That entry is an
   * old one with a stored name, and Cloud no longer knows this person.
   */
  const addBase = async (manager: Person, name: string, { clickhouse = true } = {}): Promise<Base> => {
    const base = await fixtureBase();
    const mark = `mark_${crypto.randomUUID().slice(0, 8)}`;
    const [sourceId, metricId, seriesId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const [source, alert] = [newShortId(), newShortId()];
    bases.push({ ...base, name, mark, sourceId, source, alert });
    await sql`UPDATE pulse.bases SET name = ${name} WHERE id = ${base.id}::uuid`;
    const [entry] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${manager.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${base.id}::uuid, ${entry!.id}::uuid)`;
    await sql`INSERT INTO pulse.sources (id, short_id, base_id, kind, name)
      VALUES (${sourceId}::uuid, ${source}, ${base.id}::uuid, 'http_ingest', ${`Source ${mark}`})`;
    await sql`INSERT INTO pulse.metric_defs (id, base_id, name, type) VALUES (${metricId}::uuid, ${base.id}::uuid, ${mark}, 'gauge')`;
    await sql`INSERT INTO pulse.metric_series (id, base_id, metric_id, source_id, series_key)
      VALUES (${seriesId}::uuid, ${base.id}::uuid, ${metricId}::uuid, ${sourceId}::uuid, ${mark})`;
    await sql`INSERT INTO pulse.alert_rules (short_id, base_id, name, sql, comparison, warn, min_duration_seconds, interval_seconds)
      VALUES (${alert}, ${base.id}::uuid, ${`Alert ${mark}`}, 'SELECT 1 AS value', 'above', 1, 0, 300)`;
    await sql`INSERT INTO pulse.base_activity (base_id, kind, actor, data) VALUES (${base.id}::uuid, 'source.created',
      (${JSON.stringify({ kind: "user", id: crypto.randomUUID(), name: `Maker ${mark}` })}::text)::jsonb,
      ${JSON.stringify({ sourceId: source })}::text::jsonb)`;
    if (clickhouse) {
      await createBaseLifecycle(store)(base.id);
      await store.query(
        `INSERT INTO ${quoteIdentifier(base.database)}._series(series_id,metric,type,source_id,version)
         VALUES({series:UUID},{metric:String},'gauge',{source:UUID},1)`,
        { series: seriesId, metric: mark, source: sourceId },
      );
    } else await sql`UPDATE pulse.base_stores SET state = 'active', operation = NULL WHERE base_id = ${base.id}::uuid`;
    return bases.at(-1)!;
  };

  const addAccount = async (sort: Sort, params: { person: Person; base: Base; name?: string }) => {
    const name = params.name ?? "Backup script";
    const bound = (resourceType: string, resourceId: string, appId = "pulse") =>
      serviceAccounts.createResourceBound({ name, appId, resourceType, resourceId });
    const create = {
      owner: () => asCore(() => serviceAccounts.createUserDelegated({ name, delegatedUserId: params.person.id })),
      own: () => asCore(() => serviceAccounts.createOwnOfPerson({ name, userId: params.person.id })),
      "of a base": () => bound("base", params.base.shortId),
      "of a source": () => bound("source", params.base.source),
      "of an object in another app": () => bound("space", newShortId(), "spaces"),
      "of the organization": () => serviceAccounts.createStandalone({ name: params.name ?? `Nightly ${crypto.randomUUID()}` }),
      Code: async () => {
        const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
        return { ok: true as const, data: (await serviceAccounts.get({ id }))! };
      },
      "of an app": async () => {
        const id = `fixture-${crypto.randomUUID().slice(0, 8)}`;
        return serviceAccounts.createResourceBound({ name, appId: id, resourceType: "cloud.app", resourceId: id });
      },
    };
    const account = must(await create[sort]());
    accounts.push(account.id);
    return account;
  };

  /** Shares through the route that the access dialog uses. */
  const share = (by: Person, base: Pick<Base, "shortId">, accountId: string, permission: Level) =>
    by.api(`/bases/${base.shortId}/access`, "POST", {
      principal: { type: "service_account", serviceAccountId: accountId },
      permission,
    });

  /** An account with a key, made as the section "Service accounts" does it. */
  const createAt = async (by: Person, type: "base" | "source", shortId: string, level: Level, name = "Collector") => {
    const response = await by.api(accountsAt(type, shortId), "POST", { name, level, key: { expiresAt: null } });
    if (response.status !== 201) throw new Error(`The service account was not created: ${await response.text()}`);
    const { account, key } = (await response.json()) as { account: { id: string }; key: { token: string } };
    accounts.push(account.id);
    return { id: account.id, api: askWith({ authorization: `Bearer ${key.token}` }) };
  };

  /** Signs in with this account through OAuth, which always names what the program may do. */
  const oauth = async (accountId: string, scopes: string[]): Promise<Ask> => {
    const token = `oauth-${crypto.randomUUID()}`;
    signedIn.set(token, { account: (await serviceAccounts.get({ id: accountId }))!, scopes });
    return askWith({ authorization: `Bearer ${token}` });
  };

  /** The one key of the account, with the limit under test. A key of an own account never has a limit, but an OAuth sign-in can. */
  const keyOf = async (account: ServiceAccount, scopes: string[] | null) => {
    if (account.owner.kind === "person" && account.access === "own" && scopes) {
      const token = `oauth-${crypto.randomUUID()}`;
      signedIn.set(token, { account, scopes });
      return token;
    }
    // The key of an app cannot be made without a limit.
    const first = account.resourceType === "cloud.app" ? ["read"] : null;
    const token =
      keys.get(account.id) ??
      must(await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Test key", scopes: first })))
        .token;
    keys.set(account.id, token);
    await sql`UPDATE auth.service_account_credentials SET scopes = ${scopes === null ? null : toPgTextArray(scopes)}::text[]
      WHERE service_account_id = ${account.id}::uuid`;
    return token;
  };

  /** Signs in. `scopes` is the limit of this sign-in, and null means no limit. The last sign-in of an account counts. */
  const signIn = async (account: ServiceAccount, person: Person, scopes: string[] | null = null): Promise<Program> => {
    const asPerson = account.access === "owner";
    const identity = adminFixtureIdentity(person.id, false).actor;
    const user = asPerson && identity.kind === "user" ? { ...identity.user, displayName: person.name } : null;
    const token = isCodeAccount(account) ? null : await keyOf(account, scopes);
    const context = (call: { target?: CloudResourceRef; idempotencyKey?: string } = {}): CapabilityExecutionContext =>
      withAuthority({
        actor: {
          kind: "service_account",
          serviceAccount: account,
          delegatedUser: user,
          ...(scopes === null ? { credentialId: account.id, scopes: [], unscoped: true as const } : { scopes }),
        },
        accessSubject: asPerson
          ? { type: "user", userId: person.id, delegatedByServiceAccountId: account.id }
          : { type: "service_account", serviceAccountId: account.id },
        user,
        origin: "http",
        locale: "en",
        requestId: crypto.randomUUID(),
        idempotencyKey: call.idempotencyKey ?? crypto.randomUUID(),
        signal: new AbortController().signal,
        ...(call.target ? { target: call.target } : {}),
      });
    return {
      account,
      api: token ? askWith({ authorization: `Bearer ${token}` }) : null,
      token,
      run: async (kind, name, input, call) => {
        const operation = (pulseCapabilities[kind] as Record<string, any>)[name];
        const result = await operation.run(operation.input.parse(input), context(call));
        return {
          ok: result.ok,
          status: result.ok ? 200 : result.error.status,
          text: JSON.stringify(result.ok ? result.data : result.error),
          data: result.ok ? result.data.data : null,
        };
      },
      review: async (action, input, target) => {
        const operation = (pulseCapabilities.actions as Record<string, any>)[action];
        const result = await operation.review(operation.input.parse(input), context({ target }));
        return result.ok ? 200 : result.error.status;
      },
      nav: async () => JSON.stringify(await baseNav(must(capabilityScope(context())))),
    };
  };

  const close = async () => {
    restore();
    for (const base of bases) await cleanupFixtureBase(base);
    for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of groups) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of people) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    sqlAdmission.close();
  };

  return { open, addPerson, addGroup, addBase, addAccount, createAt, oauth, share, signIn, close, store };
};
