// Which sign-in may stand beside which account in an internal call: Core decides when it signs, the application when it
// admits. Every call is also signed by hand, so that a refusal of Core hides nothing of the application.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from "jose";
import { AGENT_KINDS, type AgentKind } from "../../../packages/cloud/src/ai/agents/kinds";
import { deletePersonalAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import type { User } from "../../../packages/cloud/src/contracts/shared";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import type { RequestAuthority } from "../../../packages/cloud/src/server/middleware/auth";
import { accounts as directory, type ServiceAccount, serviceAccounts } from "../../../packages/cloud/src/services";
import {
  CLOUD_IDENTITY_ALGORITHM,
  CLOUD_INVOCATION_PROTOCOL_VERSION,
  CLOUD_INVOCATION_TOKEN_TYPE,
} from "../../../packages/cloud/src/services/identity/constants";
import { resolveInvocationAuthority } from "../../../packages/cloud/src/services/identity/invocation-actor";
import {
  delegateSessionToAccount,
  invocationAuthorityFromRequest,
} from "../../../packages/cloud/src/services/identity/invocation-authority";
import {
  type CloudInvocationClaims,
  type InvocationAuthority,
  verifyInvocationToken,
} from "../../../packages/cloud/src/services/identity/invocation-token";
import { issueInvocationToken } from "../../../packages/cloud/src/services/identity/issue-invocation";
import { mandateOf, prepareAgents } from "../../../scripts/fixtures/agents";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey) {
  const database = await useMigratedDatabase("sign_in_cases");
  afterAll(() => database.drop());
}

const TARGET = "casesapp";
const issuer = "https://cloud.test";
const kid = crypto.randomUUID();
const operation = "capability.query:seen";

/** The five ways to sign in, as the claims of a call name them. */
const SIGN_INS = {
  "session, browser": { credential_kind: "session", scopes: [] },
  "session, mobile app": { credential_kind: "session", session_kind: "app", scopes: [] },
  oauth: { credential_kind: "oauth", scopes: ["read"] },
  api_key: { credential_kind: "api_key", credential_id: crypto.randomUUID(), scopes: ["read"] },
  mandate: {
    credential_kind: "mandate",
    scopes: [],
    mandate_id: crypto.randomUUID(),
    mandate_revision: 1,
    workload_type: "fixture.report",
    workload_id: "report-1",
  },
} satisfies Record<string, Pick<InvocationAuthority, "credential_kind" | "scopes"> & Partial<InvocationAuthority>>;

type SignIn = keyof typeof SIGN_INS;
const PRINCIPALS = [
  "the person",
  "own account of this person",
  "account of another person",
  "account with rights of its own",
  "account of an object",
  "account of an app",
  "account of a Code",
  "account of the organization",
  "disabled account",
  "personal agent of this person",
  "personal agent of another person",
  "shared agent",
  "shared agent that this person manages",
  "shared agent with private chats",
  "disabled personal agent",
  "ended personal agent",
  "personal agent of a locked person",
  "personal agent of an expired person",
  "personal agent of a deleted person",
] as const;
type Principal = (typeof PRINCIPALS)[number];
type AccountPrincipal = Exclude<Principal, "the person">;
/** Every kind of agent has its row. A new kind needs one too, with an answer for each sign-in. */
const ROW_OF_AGENT = {
  personal: "personal agent of this person",
  team: "shared agent",
  private_chats: "shared agent with private chats",
} satisfies Record<AgentKind, Principal>;
/** With whose rights the call was accepted, or that no way to name them was accepted. */
type Answer = "rights of the person" | "rights of the account" | "refused";

const ACCOUNT_CASES = {
  "the person": "refused",
  "own account of this person": "rights of the person",
  "account of another person": "refused",
  "account with rights of its own": "rights of the account",
  "account of an object": "rights of the account",
  "account of an app": "rights of the account",
  // It acts only through the mandate of its Code, which none of these sign-ins is.
  "account of a Code": "refused",
  "account of the organization": "rights of the account",
  "disabled account": "refused",
  "personal agent of this person": "rights of the person",
  "personal agent of another person": "refused",
  "shared agent": "rights of the account",
  "shared agent that this person manages": "rights of the account",
  "shared agent with private chats": "rights of the account",
  "disabled personal agent": "refused",
  "ended personal agent": "refused",
  "personal agent of a locked person": "refused",
  "personal agent of an expired person": "refused",
  "personal agent of a deleted person": "refused",
} satisfies Record<Principal, Answer>;
const SESSION_CASES = {
  "the person": "rights of the person",
  "own account of this person": "rights of the person",
  "account of another person": "refused",
  "account with rights of its own": "refused",
  "account of an object": "refused",
  "account of an app": "refused",
  "account of a Code": "refused",
  "account of the organization": "refused",
  "disabled account": "refused",
  "personal agent of this person": "rights of the person",
  "personal agent of another person": "refused",
  "shared agent": "refused",
  "shared agent that this person manages": "refused",
  "shared agent with private chats": "refused",
  "disabled personal agent": "refused",
  "ended personal agent": "refused",
  "personal agent of a locked person": "refused",
  "personal agent of an expired person": "refused",
  "personal agent of a deleted person": "refused",
} satisfies Record<Principal, Answer>;
/** Core sees from the account alone that it does not act for the person who signed in, and puts none of these beside a session. */
const NEVER_BESIDE_A_SESSION: AccountPrincipal[] = [
  "account of another person",
  "account with rights of its own",
  "account of an object",
  "account of an app",
  "account of a Code",
  "account of the organization",
  "personal agent of another person",
  "shared agent",
  "shared agent that this person manages",
  "shared agent with private chats",
];
const EXPECTED: Record<SignIn, Record<Principal, Answer>> = {
  "session, browser": SESSION_CASES,
  "session, mobile app": SESSION_CASES,
  oauth: { ...ACCOUNT_CASES, "the person": "rights of the person" },
  api_key: ACCOUNT_CASES,
  mandate: { ...ACCOUNT_CASES, "the person": "rights of the person" },
};

/**
 * How many queries signing and admission cost together, measured before a call could name an account beside a session. Under a
 * mandate an account that acts for its person costs one more for each of the two: the mandate is a read of its own, because an
 * application with a database role of its own may not be allowed to read any.
 */
const KNOWN_FORMS: [SignIn, Principal, number][] = [
  ["session, browser", "the person", 4],
  ["session, mobile app", "the person", 4],
  ["oauth", "the person", 4],
  ["oauth", "own account of this person", 4],
  ["api_key", "own account of this person", 4],
  ["mandate", "the person", 4],
  ["mandate", "own account of this person", 6],
];

suiteFor("database", "valkey")("which sign-in may stand beside which account", () => {
  let signer: { kid: string; key: CryptoKey; signUntil: Date };
  let key: JWTVerifyGetKey;
  let anna = "";
  const agents = prepareAgents();
  const ids = {} as Record<AccountPrincipal, string>;
  /** What Core had loaded before an account or its person ended. */
  const loaded = {} as Record<AccountPrincipal, ServiceAccount>;
  /** The mandate of every agent and of every account that acts for a person. Without an active one, a call is refused for that reason alone. */
  const mandates: Partial<Record<Principal, Partial<InvocationAuthority>>> = {};
  /** Who signs in beside the account, when it is not Anna. */
  const signedIn: Partial<Record<Principal, string>> = {};
  const people = {} as Record<string, User>;
  const personOf = (principal: Principal) => signedIn[principal] ?? anna;
  const claimsOfSignIn = (signIn: SignIn, principal: Principal) => {
    const mandate = signIn === "mandate" ? mandates[principal] : undefined;
    return { ...SIGN_INS[signIn], ...mandate };
  };

  const addMandate = async (accountId: string, personId: string) => {
    const [mandate] = await sql<{ id: string }[]>`
      INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
      VALUES ('service_account', ${accountId}::uuid, 'core', 'example', ${accountId}, '{"version": 1}'::jsonb, ${personId}::uuid)
      RETURNING id`;
    return mandate!.id;
  };
  const createPerson = async (uid: string) => {
    const id = await agents.addPerson(uid);
    people[id] = (await directory.users.get({ id }))!;
    return id;
  };
  const created = async (account: ReturnType<typeof serviceAccounts.createUserDelegated>) => {
    const result = await account;
    if (!result.ok) throw new Error(result.error.message);
    return result.data.id;
  };
  afterAll(() => agents.cleanUp());

  beforeAll(async () => {
    const pair = await generateKeyPair(CLOUD_IDENTITY_ALGORITHM, { extractable: true });
    signer = { kid, key: pair.privateKey, signUntil: new Date(Date.now() + 3_600_000) };
    key = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: CLOUD_IDENTITY_ALGORITHM, kid, use: "sig" }] });
    anna = await createPerson("cases-anna");
    const bert = await createPerson("cases-bert");
    ids["own account of this person"] = await created(serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: anna }));
    ids["account of another person"] = await created(serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: bert }));
    ids["account with rights of its own"] = await created(
      serviceAccounts.createOwnOfPerson({ name: "Backup", userId: anna, createdBy: anna }),
    );
    const [box] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, created_by)
      VALUES ('Box import', 'resource_bound', ${TARGET}, 'box', 'box-1', ${anna}::uuid) RETURNING id`;
    ids["account of an object"] = box!.id;
    ids["account of an app"] = await created(
      serviceAccounts.getOrCreateResourceBound({ name: "Boxes", appId: TARGET, resourceType: "cloud.app", resourceId: TARGET }),
    );
    ids["account of a Code"] = (await insertCodeAccount(`${TARGET}.box:box-1`)).id;
    ids["account of the organization"] = await created(serviceAccounts.createStandalone({ name: "Invoices", createdBy: anna }));
    ids["disabled account"] = await created(serviceAccounts.createUserDelegated({ name: "Old laptop", delegatedUserId: anna }));

    const manages = [{ principal: { type: "user" as const, userId: anna }, level: "admin" as const }];
    ids["personal agent of this person"] = (await agents.addPersonal(anna)).accountId;
    ids["personal agent of another person"] = (await agents.addPersonal(bert)).accountId;
    ids["shared agent"] = (await agents.addTeam()).accountId;
    ids["shared agent that this person manages"] = (await agents.addTeam({ grants: manages })).accountId;
    ids["shared agent with private chats"] = (await agents.addPrivateChats({ grants: manages })).accountId;
    ids["disabled personal agent"] = (await agents.addPersonal(anna)).accountId;
    const ended = await agents.addPersonal(anna);
    ids["ended personal agent"] = ended.accountId;
    for (const state of ["a locked", "an expired", "a deleted"] as const) {
      const person = await createPerson(`cases-${state.split(" ")[1]}`);
      signedIn[`personal agent of ${state} person`] = person;
      ids[`personal agent of ${state} person`] = (await agents.addPersonal(person)).accountId;
    }
    for (const [principal, id] of Object.entries(ids) as [AccountPrincipal, string][])
      loaded[principal] = (await serviceAccounts.get({ id }))!;
    for (const [principal, { id, owner, access }] of Object.entries(loaded) as [AccountPrincipal, ServiceAccount][])
      mandates[principal] =
        (await mandateOf(id)) ??
        (access === "owner" && owner?.kind === "person" ? { mandate_id: await addMandate(id, owner.userId) } : undefined);

    for (const principal of ["disabled account", "disabled personal agent"] as const)
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${ids[principal]}::uuid`;
    const deleted = await deletePersonalAgent({ userId: anna, shortId: ended.shortId });
    if (!deleted.ok) throw new Error(deleted.error.message);
    // The account is still there for what the agent did, so each sign-in has to refuse it.
    expect((await serviceAccounts.get({ id: ended.accountId }))?.status).toBe("disabled");
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${signedIn["personal agent of a locked person"]!}::uuid`;
    await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${signedIn["personal agent of an expired person"]!}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${signedIn["personal agent of a deleted person"]!}::uuid`;
  });

  /** Every way to name this principal: the person alone, the account for the person, and the account alone. */
  const namings = (
    principal: Principal,
  ): Pick<InvocationAuthority, "sub" | "principal_type" | "access_subject_type" | "access_subject_id" | "delegated_user_id">[] => {
    if (principal === "the person") return [{ sub: anna, principal_type: "user", access_subject_type: "user", access_subject_id: anna }];
    const sub = ids[principal];
    const person = personOf(principal);
    return [
      { sub, principal_type: "service_account", access_subject_type: "user", access_subject_id: person, delegated_user_id: person },
      { sub, principal_type: "service_account", access_subject_type: "service_account", access_subject_id: sub },
    ];
  };
  const expected = { targetAppId: TARGET, operation, schemaHash: null };
  const admitted = async (token: string): Promise<Answer> => resolved(await verifyInvocationToken(token, expected, { issuer, key }));
  const resolved = async (claims: CloudInvocationClaims | null): Promise<Answer> => {
    const authority = claims && (await resolveInvocationAuthority(claims));
    if (!authority) return "refused";
    return authority.accessSubject.type === "user" ? "rights of the person" : "rights of the account";
  };
  const byCore = (authority: InvocationAuthority): Promise<Answer> =>
    issueInvocationToken(
      { targetAppId: TARGET, callingAppId: "core", operation, schemaHash: null, authority, signer, issuer },
      { getApp: async (id) => ({ id, access: appAccess.signedIn() }) },
    ).then(
      ({ token }) => admitted(token),
      () => "refused" as const,
    );
  const claimsOf = (authority: InvocationAuthority): CloudInvocationClaims => {
    const now = Math.floor(Date.now() / 1_000);
    return {
      ...authority,
      iss: issuer,
      aud: `app:${TARGET}`,
      token_use: "invocation",
      act: { sub: "app:core" },
      op: operation,
      schema_hash: null,
      ver: CLOUD_INVOCATION_PROTOCOL_VERSION,
      jti: crypto.randomUUID(),
      iat: now,
      nbf: now,
      exp: now + 30,
    };
  };
  const byHand = async (authority: InvocationAuthority): Promise<Answer> =>
    admitted(
      await new SignJWT(claimsOf(authority))
        .setProtectedHeader({ alg: CLOUD_IDENTITY_ALGORITHM, typ: CLOUD_INVOCATION_TOKEN_TYPE, kid })
        .sign(signer.key),
    );
  const fromDatabase = (authority: InvocationAuthority): Promise<Answer> => resolved(claimsOf(authority));
  const table = async (accept: (authority: InvocationAuthority) => Promise<Answer>) => {
    const answers = {} as Record<SignIn, Record<Principal, Answer>>;
    for (const signIn of Object.keys(SIGN_INS) as SignIn[]) {
      answers[signIn] = {} as Record<Principal, Answer>;
      for (const principal of PRINCIPALS) {
        const accepted = new Set<Answer>();
        for (const naming of namings(principal)) accepted.add(await accept({ ...naming, ...claimsOfSignIn(signIn, principal) }));
        accepted.delete("refused");
        expect(accepted.size, `${signIn}: ${principal}`).toBeLessThan(2);
        answers[signIn][principal] = [...accepted][0] ?? "refused";
      }
    }
    return answers;
  };

  /** The own sign-in of a person, as Core knows it in the browser and in the mobile app. */
  const sessionOf = (userId: string, sessionKind?: "app"): RequestAuthority => ({
    actor: { kind: "user", user: people[userId]!, ...(sessionKind ? { sessionKind } : {}) },
    accessSubject: { type: "user", userId },
    credentialKind: "session",
    scopes: [],
    credentialProof: {
      kind: "session",
      userId,
      sid: crypto.randomUUID(),
      authEpoch: 0,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  test("every kind of agent has its row", () => {
    expect(Object.keys(ROW_OF_AGENT).sort()).toEqual(Object.keys(AGENT_KINDS).sort());
    for (const kind of Object.keys(AGENT_KINDS) as AgentKind[]) {
      const { owner, access } = loaded[ROW_OF_AGENT[kind]];
      expect({ kind, owned: owner?.kind === "person", access }).toEqual({
        kind,
        owned: AGENT_KINDS[kind].owned,
        access: AGENT_KINDS[kind].accountAccess,
      });
    }
  });

  test.each([
    ["browser", undefined],
    ["mobile app", "app"],
  ] as const)("when Core puts the account beside the session (%s)", async (_name, sessionKind) => {
    const answers: Partial<Record<Principal, Answer>> = {};
    const refusedAtOnce: AccountPrincipal[] = [];
    for (const [principal, account] of Object.entries(loaded) as [AccountPrincipal, ServiceAccount][]) {
      let beside: RequestAuthority;
      try {
        beside = delegateSessionToAccount(sessionOf(personOf(principal), sessionKind), account);
      } catch (error) {
        expect(String(error)).toContain("acts for this person");
        refusedAtOnce.push(principal);
        answers[principal] = "refused";
        continue;
      }
      answers[principal] = await byCore(invocationAuthorityFromRequest(beside));
    }
    const { "the person": _alone, ...expectedAnswers } = SESSION_CASES;
    expect(answers).toEqual(expectedAnswers);
    expect(refusedAtOnce.sort()).toEqual([...NEVER_BESIDE_A_SESSION].sort());
  });

  test("Core puts the personal agent beside no other sign-in of its person", () => {
    const agent = loaded["personal agent of this person"];
    const session = sessionOf(anna);
    const person = people[anna]!;
    const accessSubject = { type: "user" as const, userId: anna };
    const key = {
      kind: "service_account" as const,
      serviceAccount: loaded["own account of this person"],
      delegatedUser: person,
      scopes: ["read"],
      credentialId: crypto.randomUUID(),
    };
    const provenance = {
      kind: "invocation" as const,
      callingAppId: "core",
      credentialKind: "session" as const,
      invocationId: crypto.randomUUID(),
    };
    const others: Record<string, RequestAuthority> = {
      "a session that already acts for an account": delegateSessionToAccount(session, agent),
      "a passed-on call": { ...session, credentialKind: "invocation", actor: { kind: "user", user: person, delegation: provenance } },
      oauth: { ...session, credentialKind: "oauth", scopes: ["read"], actor: { kind: "user", user: person, oauthScopes: ["read"] } },
      "an API key": { actor: key, accessSubject, credentialKind: "api_key", scopes: ["read"] },
    };
    for (const [name, other] of Object.entries(others)) expect(() => delegateSessionToAccount(other, agent), name).toThrow("own session");
  });

  test("when Core signs", async () => {
    const answers = await table(byCore);
    expect(answers).toEqual(EXPECTED);
  });

  test("when the application admits a call that somebody signed by hand", async () => {
    const answers = await table(byHand);
    expect(answers).toEqual(EXPECTED);
  });

  test("when only the database decides, without the check of the form before it", async () => {
    const answers = await table(fromDatabase);
    // Only the form says that a key always belongs to an account. For the person alone the database has no objection.
    expect(answers).toEqual({ ...EXPECTED, api_key: { ...ACCOUNT_CASES, "the person": "rights of the person" } });
  });

  test("a call of a form that existed before costs a known number of queries", async () => {
    const meter = await meterSql();
    try {
      const counts: Record<string, number> = {};
      for (const [signIn, principal, count] of KNOWN_FORMS) {
        const [authority] = namings(principal);
        const call = { ...authority!, ...claimsOfSignIn(signIn, principal) };
        // The first call fills the caches of the process.
        await byCore(call);
        counts[`${signIn}: ${principal}`] = (
          await meter.during(async () => expect(await byCore(call)).toBe("rights of the person"))
        ).length;
        expect(count).toBeGreaterThan(0);
      }
      expect(counts).toEqual(Object.fromEntries(KNOWN_FORMS.map(([signIn, principal, count]) => [`${signIn}: ${principal}`, count])));
    } finally {
      await meter.close();
    }
  });
});
