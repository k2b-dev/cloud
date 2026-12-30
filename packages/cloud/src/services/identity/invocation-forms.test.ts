// The claims of the calls that existed before a call could name an account beside a session, or a limit. They are fixed
// letter by letter, because applications of the newest release read them too.
import { expect, test } from "bun:test";
import { generateKeyPair } from "jose";
import type { RequestAuthority } from "../../server/middleware/auth";
import {
  authorityFromParentInvocation,
  delegateSessionToAccount,
  invocationAuthorityFromRequest,
  withSignInLimit,
} from "./invocation-authority";
import { INVOCATION_FORMS, INVOCATION_FORMS_HEADER, refusedAsUnknownForm } from "./invocation-forms";
import { type InvocationAuthority, signInvocationToken } from "./invocation-token";
import { acceptedByLastRelease } from "./invocation-token.last-release.test-fixture";

const PERSON = "7bd9706e-6c70-4dd5-946f-0caac02bfc2a";
const ACCOUNT = "dd3f5bad-53ac-41e6-a1dc-98a7db0ffb9c";
const KEY = "a9bacd3c-67e2-4b41-84eb-7a64bb0a2089";
const MANDATE = "5bb057b0-376a-4a9c-856c-aa62c1f49ccb";
const CALL = "11111111-1111-4111-8111-111111111111";
const ENDS = "2026-09-02T08:00:00.000Z";

const user: Extract<RequestAuthority["actor"], { kind: "user" }>["user"] = {
  id: PERSON,
  uid: "anna",
  provider: "local",
  ipa: null,
  profile: "user",
  roles: ["user"],
  displayName: "Anna Berger",
  givenname: "Anna",
  sn: "Berger",
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const account = (own: boolean): Extract<RequestAuthority["actor"], { kind: "service_account" }>["serviceAccount"] => ({
  id: ACCOUNT,
  name: "Laptop",
  kind: own ? "user_delegated" : "standalone",
  status: "active",
  delegatedUserId: own ? PERSON : null,
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2026-09-01T00:00:00.000Z",
});
const ofPerson = { type: "user" as const, userId: PERSON };
const operation = { op: "capability.query:seen", schema_hash: null, ver: 1 };
const life = { jti: CALL, iat: 1788307200, nbf: 1788307200, exp: 1788307230 };
const base = { ...operation, ...life };
const call = { iss: "https://cloud.example", aud: "app:mail", token_use: "invocation" };
const byCore = { act: { sub: "app:core" } };
const person = { sub: PERSON, principal_type: "user", access_subject_type: "user", access_subject_id: PERSON };
const forPerson = {
  sub: ACCOUNT,
  principal_type: "service_account",
  access_subject_type: "user",
  access_subject_id: PERSON,
  delegated_user_id: PERSON,
};
const alone = { sub: ACCOUNT, principal_type: "service_account", access_subject_type: "service_account", access_subject_id: ACCOUNT };
const mandate = { mandate_id: MANDATE, mandate_revision: 2, workload_type: "fixture.report", workload_id: "report-1" };
const session = { kind: "session" as const, userId: PERSON, sid: KEY, authEpoch: 0, expiresAt: ENDS };

const requests: [string, RequestAuthority, object][] = [
  [
    "a browser",
    { actor: { kind: "user", user }, accessSubject: ofPerson, credentialKind: "session", scopes: [], credentialProof: session },
    { ...call, ...person, ...byCore, credential_kind: "session", credential_expires_at: ENDS, scopes: [], ...base },
  ],
  [
    "the mobile app",
    {
      actor: { kind: "user", user, sessionKind: "app" },
      accessSubject: ofPerson,
      credentialKind: "session",
      scopes: [],
      credentialProof: session,
    },
    { ...call, ...person, ...byCore, credential_kind: "session", session_kind: "app", credential_expires_at: ENDS, scopes: [], ...base },
  ],
  [
    "a program of a person",
    {
      actor: { kind: "user", user, oauthScopes: ["read", "openid"] },
      accessSubject: ofPerson,
      credentialKind: "oauth",
      scopes: ["read", "openid"],
      credentialProof: { kind: "oauth", payload: { client_id: "cloud-cli", exp: Date.parse(ENDS) / 1_000 } },
    },
    {
      ...call,
      ...person,
      ...byCore,
      credential_kind: "oauth",
      oauth_client_id: "cloud-cli",
      credential_expires_at: ENDS,
      scopes: ["openid", "read"],
      ...base,
    },
  ],
  [
    "a key of a person",
    {
      actor: {
        kind: "service_account",
        serviceAccount: account(true),
        delegatedUser: user,
        scopes: [],
        unscoped: true,
        credentialId: KEY,
        credentialExpiresAt: ENDS,
      },
      accessSubject: { ...ofPerson, delegatedByServiceAccountId: ACCOUNT },
      credentialKind: "api_key",
      scopes: [],
    },
    {
      ...call,
      ...forPerson,
      ...byCore,
      credential_kind: "api_key",
      credential_id: KEY,
      credential_expires_at: ENDS,
      scopes: null,
      ...base,
    },
  ],
  [
    "a key of an account with rights of its own",
    {
      actor: { kind: "service_account", serviceAccount: account(false), delegatedUser: null, scopes: ["write", "read"], credentialId: KEY },
      accessSubject: { type: "service_account", serviceAccountId: ACCOUNT },
      credentialKind: "api_key",
      scopes: ["write", "read"],
    },
    { ...call, ...alone, ...byCore, credential_kind: "api_key", credential_id: KEY, scopes: ["read", "write"], ...base },
  ],
];
const mandates: [string, InvocationAuthority, object][] = [
  [
    "a mandate of a person",
    { ...person, principal_type: "user", access_subject_type: "user", credential_kind: "mandate", scopes: [], ...mandate },
    { ...call, ...person, ...byCore, credential_kind: "mandate", scopes: [], ...operation, ...mandate, ...life },
  ],
  [
    "a mandate of an account",
    {
      ...alone,
      principal_type: "service_account",
      access_subject_type: "service_account",
      credential_kind: "mandate",
      scopes: [],
      ...mandate,
    },
    { ...call, ...alone, ...byCore, credential_kind: "mandate", scopes: [], ...operation, ...mandate, ...life },
  ],
];

const sign = async (authority: InvocationAuthority) => {
  const { privateKey } = await generateKeyPair("RS256");
  return (
    await signInvocationToken({
      targetAppId: "mail",
      callingAppId: "core",
      operation: "capability.query:seen",
      schemaHash: null,
      authority,
      issuedAt: new Date(base.iat * 1_000),
      jti: CALL,
      signer: { kid: KEY, key: privateKey, signUntil: new Date(base.exp * 1_000) },
      issuer: "https://cloud.example",
    })
  ).claims;
};

test.each([
  ...requests.map(([name, request, claims]) => [name, () => invocationAuthorityFromRequest(request), claims] as const),
  ...mandates.map(([name, authority, claims]) => [name, () => authority, claims] as const),
])("the claims of %s stay letter by letter, also in a passed-on call", async (name, authority, claims) => {
  const signed = await sign(authority());
  expect(JSON.stringify(signed)).toBe(JSON.stringify(claims));
  expect(authorityFromParentInvocation(signed)).toEqual(authority());
  // A key without scopes is newer than the release, every other call reaches its applications as before.
  expect(acceptedByLastRelease(signed)).toBe(name !== "a key of a person");
});

const [[, browser], [, phone]] = requests as [(typeof requests)[number], (typeof requests)[number]];
const own = { ...account(true), owner: { kind: "person" as const, userId: PERSON }, access: "owner" as const };
/** Cloud looks after this account for the person: the older fields say nothing about it. */
const ofAgent = { ...own, name: "Gustav", kind: null, delegatedUserId: null };
const [, mandated] = mandates[0]!;

test("an account beside the session of its person is a new form, which the newest release refuses", async () => {
  const expected = { ...call, ...forPerson, ...byCore, credential_kind: "session" };
  const end = { credential_expires_at: ENDS, scopes: [], ...base };
  for (const [request, claims] of [
    [browser, { ...expected, ...end }],
    [phone, { ...expected, session_kind: "app", ...end }],
  ] as const) {
    const authority = invocationAuthorityFromRequest(delegateSessionToAccount(request, own));
    expect(invocationAuthorityFromRequest(delegateSessionToAccount(request, ofAgent))).toEqual(authority);
    const signed = await sign(authority);
    expect(JSON.stringify(signed)).toBe(JSON.stringify(claims));
    expect(authorityFromParentInvocation(signed)).toEqual(authority);
    expect(acceptedByLastRelease(signed)).toBe(false);
  }
});

test("the limit of a sign-in beside a mandate is a new form, which the newest release refuses", async () => {
  for (const kind of ["oauth", "api_key"] as const)
    for (const scopes of [[], ["read"], ["mail:write", "read"]]) {
      const authority = withSignInLimit(mandated, { kind, scopes: [...scopes].reverse() });
      const signed = await sign(authority);
      expect(signed.sign_in_limit).toEqual({ kind, scopes });
      expect(authorityFromParentInvocation(signed)).toEqual(authority);
      expect(acceptedByLastRelease(signed)).toBe(false);
    }
  expect(withSignInLimit(mandated, null)).toBe(mandated);
});

test("Core puts an account only beside the own session of the person it acts for", () => {
  const otherPerson = { ...own, owner: { kind: "person" as const, userId: KEY } };
  const rightsOfItsOwn = { ...own, access: "own" as const };
  const ofOrganization = { ...own, owner: { kind: "organization" as const } };
  // The older fields alone never say whose rights an account uses.
  for (const wrong of [otherPerson, rightsOfItsOwn, ofOrganization, account(true), account(false)])
    expect(() => delegateSessionToAccount(browser, wrong)).toThrow("acts for this person");
  const delegated = delegateSessionToAccount(browser, own);
  const passedOn: RequestAuthority = {
    ...browser,
    credentialKind: "invocation",
    actor: {
      kind: "user",
      user,
      delegation: { kind: "invocation", callingAppId: "core", credentialKind: "session", invocationId: CALL },
    },
  };
  for (const wrong of [requests[2]![1], requests[3]![1], delegated, passedOn])
    expect(() => delegateSessionToAccount(wrong, own)).toThrow("own session");
});

test("a limit stands only beside a mandate and is never replaced", async () => {
  const limit = { kind: "api_key" as const, scopes: ["read"] };
  const session = invocationAuthorityFromRequest(browser);
  expect(() => withSignInLimit(session, limit)).toThrow("only beside a mandate");
  await expect(sign({ ...session, sign_in_limit: limit })).rejects.toThrow("Only a mandate invocation");
  const limited = withSignInLimit(mandated, limit);
  expect(() => withSignInLimit(limited, { kind: "api_key", scopes: ["admin"] })).toThrow("only once");
  // The limit is a copy: whoever changes the list later does not change the call.
  limit.scopes.push("admin");
  expect(limited.sign_in_limit).toEqual({ kind: "api_key", scopes: ["read"] });
});

test("an account beside a session needs its person and brings no key or program of its own", async () => {
  const beside = invocationAuthorityFromRequest(delegateSessionToAccount(browser, own));
  for (const wrong of [
    { ...beside, credential_id: KEY },
    { ...beside, oauth_client_id: "cloud-cli" },
    { ...beside, scopes: ["admin"] },
    { ...beside, scopes: null },
    { ...beside, delegated_user_id: undefined, access_subject_type: "service_account" as const, access_subject_id: ACCOUNT },
    { ...beside, access_subject_id: KEY },
  ])
    await expect(sign(wrong)).rejects.toThrow();
});

test("only a refusal of a new form by an application that does not know it asks for an update", async () => {
  const beside = invocationAuthorityFromRequest(delegateSessionToAccount(browser, own));
  const limited = withSignInLimit(mandated, { kind: "oauth", scopes: [] });
  const older = () => new Response(null, { status: 401 });
  const current = () => new Response(null, { status: 401, headers: { [INVOCATION_FORMS_HEADER]: INVOCATION_FORMS } });
  for (const form of [beside, limited]) {
    expect(refusedAsUnknownForm(form, older())).toBe(true);
    expect(refusedAsUnknownForm(form, current())).toBe(false);
    for (const status of [200, 403, 409, 503]) expect(refusedAsUnknownForm(form, new Response(null, { status }))).toBe(false);
  }
  for (const known of [invocationAuthorityFromRequest(browser), invocationAuthorityFromRequest(requests[3]![1]), mandated])
    expect(refusedAsUnknownForm(known, older())).toBe(false);
});
