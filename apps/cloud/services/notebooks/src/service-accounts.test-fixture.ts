import { spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CloudResourceRef } from "@k2b/cloud/contracts";
import {
  isCodeAccount,
  oauthTokens,
  type ServiceAccount,
  serviceAccountCredentials,
  serviceAccounts,
  toPgTextArray,
} from "@k2b/cloud/services";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { objectServiceAccountsHttp } from "../../../../../scripts/fixtures/object-service-accounts-http";
import { asCore, initializeTestPlatform } from "../../../../../scripts/fixtures/platform";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import notebooksApi from "./api";
import { notebooksCapabilities } from "./capabilities";
import { app } from "./config";
import { testUser, withAuthority } from "./permissions.test-fixture";
import { notebooksService } from "./service";

/** People, notebooks and every sort of service account, asked and shared with the way people and programs do it. */
export type Level = "read" | "write" | "admin";
export type Ask = (path: string, method?: string, body?: unknown) => Promise<Response>;
/** What a request brings along to sign in. */
type SignIn = Record<string, string>;
export type Person = { id: string; name: string; headers: SignIn; api: Ask };
export type Notebook = { id: string; shortId: string; name: string; noteId: string; note: string };
export type Sort = "owner" | "own" | "of a notebook" | "of the organization" | "of an app" | "Code";
type Capabilities = {
  run: (
    kind: "queries" | "actions",
    name: string,
    input: unknown,
    target?: CloudResourceRef,
  ) => Promise<{ ok: boolean; status: number; text: string; data: any }>;
  /** The status of the review that people see before they approve the action. */
  review: (action: string, input: unknown) => Promise<number>;
};
export type Program = Capabilities & {
  account: ServiceAccount;
  /** Null for Code. It has no key, so it only reaches capabilities. */
  headers: SignIn | null;
  api: Ask | null;
};

export const must = <T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
};

/** Notebooks with the routes for service accounts that Cloud adds to it, as people and programs reach both. */
const router = new Hono().route("/", objectServiceAccountsHttp(app.meta, notebooksCapabilities)).route("/api/notebooks", notebooksApi);
/** The routes of the section "Service accounts" of a notebook. */
export const accountsAt = (notebook: Pick<Notebook, "shortId">) => `/_cloud/service-accounts/notebook/${notebook.shortId}`;

const askWith =
  (credential: SignIn): Ask =>
  async (path, method = "GET", body) =>
    // The list of notebooks has no slash at its end.
    router.request(`/api/notebooks${path.replace(/^\/(?=\?|$)/, "")}`, {
      method,
      headers: {
        ...credential,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

/** Notebooks as Core calls it for this caller. */
const capabilitiesOf = (caller: Pick<CapabilityExecutionContext, "actor" | "accessSubject" | "user">): Capabilities => {
  const context = (target?: CloudResourceRef): CapabilityExecutionContext =>
    withAuthority({
      ...caller,
      ...(target ? { target } : {}),
      origin: "http",
      locale: "en",
      requestId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      signal: new AbortController().signal,
    });
  return {
    run: async (kind, name, input, target) => {
      const operation = (notebooksCapabilities[kind] as Record<string, any>)[name];
      const result = await operation.run(operation.input.parse(input), context(target));
      return {
        ok: result.ok,
        status: result.ok ? 200 : result.error.status,
        text: JSON.stringify(result.ok ? result.data : result.error),
        data: result.ok ? result.data.data : null,
      };
    },
    review: async (action, input) => {
      const operation = (notebooksCapabilities.actions as Record<string, any>)[action];
      const result = await operation.review(operation.input.parse(input), context());
      return result.ok ? 200 : result.error.status;
    },
  };
};

export const accountWorld = () => {
  const groups: string[] = [];
  const people: string[] = [];
  const notebooks: string[] = [];
  const accounts: string[] = [];
  const keys = new Map<string, string>();
  const signedIn = new Map<string, { account: ServiceAccount; scopes: string[] }>();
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

  const addPerson = async (name: string, admin = false): Promise<Person> => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
      VALUES (${id}::uuid, ${`${name.toLowerCase()}-${id}`}, 'local', 'user', ${name}, ${admin})`;
    people.push(id);
    const headers = { cookie: `session_token=${await createTestSession(id)}` };
    return { id, name, headers, api: askWith(headers) };
  };

  /** The same person in the Cloud app on a phone. */
  const onPhone = async (person: Person): Promise<Person> => {
    const headers = { cookie: `pwa_session=${(await createTestAppSession(person.id)).token}` };
    return { ...person, headers, api: askWith(headers) };
  };
  /** The same person, where the browser or the phone reaches a capability through Core. */
  const throughCore = (person: Person, sessionKind?: "app") => {
    const user = testUser(person.id, { displayName: person.name });
    return capabilitiesOf({
      actor: { kind: "user", user, ...(sessionKind ? { sessionKind } : {}) },
      accessSubject: { type: "user", userId: person.id },
      user,
    });
  };

  /** A group with this person as its only member. */
  const addGroup = async (member: Person) => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.groups (id, provider, name, cn) VALUES (${id}::uuid, 'local', ${id}, ${id})`;
    groups.push(id);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member.id}::uuid, ${id}::uuid)`;
    return id;
  };

  const addNotebook = async (
    manager: Person,
    name: string,
    text = "",
    { id, shortId } = { id: crypto.randomUUID() as string, shortId: testShortId() },
  ): Promise<Notebook> => {
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${id}::uuid, ${shortId}, ${name})`;
    notebooks.push(id);
    const [entry] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${manager.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${id}::uuid, ${entry!.id}::uuid)`;
    const note = await notebooksService.note.create({
      data: { notebookId: id, contentMd: `# ${name} page\n\n${text}\n` },
      creatorId: manager.id,
    });
    if (!note.ok) throw new Error(note.error);
    return { id, shortId, name, noteId: note.data.id, note: note.data.shortId };
  };

  const addAccount = async (sort: Sort, params: { person: Person; notebook: Notebook; name?: string }) => {
    const name = params.name ?? "Backup script";
    const create = {
      owner: () => asCore(() => serviceAccounts.createUserDelegated({ name, delegatedUserId: params.person.id })),
      own: () => asCore(() => serviceAccounts.createOwnOfPerson({ name, userId: params.person.id })),
      "of a notebook": () =>
        serviceAccounts.createResourceBound({
          name,
          appId: "notebooks",
          resourceType: "notebook",
          resourceId: params.notebook.shortId,
        }),
      "of the organization": () => serviceAccounts.createStandalone({ name: params.name ?? `Nightly ${crypto.randomUUID()}` }),
      "of an app": () => {
        const appId = `demo-${crypto.randomUUID().slice(0, 8)}`;
        return serviceAccounts.createResourceBound({ name, appId, resourceType: "cloud.app", resourceId: appId });
      },
      Code: async () => {
        const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
        return { ok: true as const, data: (await serviceAccounts.get({ id }))! };
      },
    };
    const account = must(await create[sort]());
    accounts.push(account.id);
    return account;
  };

  /** Lets the cleanup delete an account that a test made through a route. */
  const made = (accountId: string) => void accounts.push(accountId);

  /** Shares through the route that the access dialog uses. */
  const share = (by: Person, notebook: Pick<Notebook, "shortId">, accountId: string, permission: Level) =>
    by.api(`/${notebook.shortId}/access`, "POST", {
      principal: { type: "service_account", serviceAccountId: accountId },
      permission,
    });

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
    const user = asPerson ? testUser(person.id, { displayName: person.name }) : null;
    const token = isCodeAccount(account) ? null : await keyOf(account, scopes);
    const headers = token ? { authorization: `Bearer ${token}` } : null;
    return {
      account,
      headers,
      api: headers && askWith(headers),
      ...capabilitiesOf({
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
      }),
    };
  };

  const close = async () => {
    oauth.mockRestore();
    for (const id of notebooks) {
      const rows = await sql<{ id: string }[]>`SELECT access_id AS id FROM notebooks.notebook_access WHERE notebook_id = ${id}::uuid`;
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
      for (const row of rows) await sql`DELETE FROM auth.access WHERE id = ${row.id}::uuid`;
    }
    for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of groups) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of people) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  };

  /** A key with all rights of this person, as they use it in the terminal. */
  const personalKey = async (person: Person, notebook: Notebook) =>
    keyOf(await addAccount("owner", { person, notebook, name: "Terminal" }), null);
  /** Notebooks at an address of its own, for `cld`. */
  const serve = () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => router.fetch(request) });

  /** Only the process of Notebooks ends what belongs to a notebook. */
  const open = () => initializeTestPlatform("notebooks");

  return {
    open,
    withKey: (token: string) => askWith({ authorization: `Bearer ${token}` }),
    addPerson,
    onPhone,
    throughCore,
    addGroup,
    addNotebook,
    addAccount,
    made,
    share,
    signIn,
    personalKey,
    serve,
    close,
  };
};
