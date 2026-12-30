// Which sign-in may stand beside which account in an internal call: Core decides when it signs, the application when it
// admits. Every call is also signed by hand, so that a refusal of Core hides nothing of the application.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from "jose";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { serviceAccounts } from "../../../packages/cloud/src/services";
import {
  CLOUD_IDENTITY_ALGORITHM,
  CLOUD_INVOCATION_PROTOCOL_VERSION,
  CLOUD_INVOCATION_TOKEN_TYPE,
} from "../../../packages/cloud/src/services/identity/constants";
import { resolveInvocationAuthority } from "../../../packages/cloud/src/services/identity/invocation-actor";
import {
  type CloudInvocationClaims,
  type InvocationAuthority,
  verifyInvocationToken,
} from "../../../packages/cloud/src/services/identity/invocation-token";
import { issueInvocationToken } from "../../../packages/cloud/src/services/identity/issue-invocation";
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
  "disabled account",
] as const;
type Principal = (typeof PRINCIPALS)[number];
/** With whose rights the call was accepted, or that no way to name them was accepted. */
type Answer = "rights of the person" | "rights of the account" | "refused";

const ACCOUNT_CASES = {
  "the person": "refused",
  "own account of this person": "rights of the person",
  "account of another person": "refused",
  "account with rights of its own": "rights of the account",
  "account of an object": "rights of the account",
  "disabled account": "refused",
} satisfies Record<Principal, Answer>;
const SESSION_CASES = {
  "the person": "rights of the person",
  "own account of this person": "rights of the person",
  "account of another person": "refused",
  "account with rights of its own": "refused",
  "account of an object": "refused",
  "disabled account": "refused",
} satisfies Record<Principal, Answer>;
const EXPECTED: Record<SignIn, Record<Principal, Answer>> = {
  "session, browser": SESSION_CASES,
  "session, mobile app": SESSION_CASES,
  oauth: { ...ACCOUNT_CASES, "the person": "rights of the person" },
  api_key: ACCOUNT_CASES,
  mandate: { ...ACCOUNT_CASES, "the person": "rights of the person" },
};

/** How many queries signing and admission cost together, measured before a call could name an account beside a session. */
const KNOWN_FORMS: [SignIn, Principal, number][] = [
  ["session, browser", "the person", 4],
  ["session, mobile app", "the person", 4],
  ["oauth", "the person", 4],
  ["oauth", "own account of this person", 4],
  ["api_key", "own account of this person", 4],
  ["mandate", "the person", 4],
  ["mandate", "own account of this person", 4],
];

suiteFor("database", "valkey")("which sign-in may stand beside which account", () => {
  let signer: { kid: string; key: CryptoKey; signUntil: Date };
  let key: JWTVerifyGetKey;
  let anna = "";
  const ids = {} as Record<Exclude<Principal, "the person">, string>;

  const createPerson = async (uid: string) => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${uid}, 'local', 'user', ${uid}) RETURNING id`;
    return user!.id;
  };
  const created = async (account: ReturnType<typeof serviceAccounts.createUserDelegated>) => {
    const result = await account;
    if (!result.ok) throw new Error(result.error.message);
    return result.data.id;
  };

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
    ids["disabled account"] = await created(serviceAccounts.createUserDelegated({ name: "Old laptop", delegatedUserId: anna }));
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${ids["disabled account"]}::uuid`;
  });

  /** Every way to name this principal: the person alone, the account for the person, and the account alone. */
  const namings = (
    principal: Principal,
  ): Pick<InvocationAuthority, "sub" | "principal_type" | "access_subject_type" | "access_subject_id" | "delegated_user_id">[] => {
    if (principal === "the person") return [{ sub: anna, principal_type: "user", access_subject_type: "user", access_subject_id: anna }];
    const sub = ids[principal];
    return [
      { sub, principal_type: "service_account", access_subject_type: "user", access_subject_id: anna, delegated_user_id: anna },
      { sub, principal_type: "service_account", access_subject_type: "service_account", access_subject_id: sub },
    ];
  };
  const expected = { targetAppId: TARGET, operation, schemaHash: null };
  const admitted = async (token: string): Promise<Answer> => {
    const claims = await verifyInvocationToken(token, expected, { issuer, key });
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
  const byHand = async (authority: InvocationAuthority): Promise<Answer> => {
    const now = Math.floor(Date.now() / 1_000);
    const claims: CloudInvocationClaims = {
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
    return admitted(
      await new SignJWT(claims)
        .setProtectedHeader({ alg: CLOUD_IDENTITY_ALGORITHM, typ: CLOUD_INVOCATION_TOKEN_TYPE, kid })
        .sign(signer.key),
    );
  };
  const table = async (accept: (authority: InvocationAuthority) => Promise<Answer>) => {
    const answers = {} as Record<SignIn, Record<Principal, Answer>>;
    for (const signIn of Object.keys(SIGN_INS) as SignIn[]) {
      answers[signIn] = {} as Record<Principal, Answer>;
      for (const principal of PRINCIPALS) {
        const accepted = new Set<Answer>();
        for (const naming of namings(principal)) accepted.add(await accept({ ...naming, ...SIGN_INS[signIn] }));
        accepted.delete("refused");
        expect(accepted.size, `${signIn}: ${principal}`).toBeLessThan(2);
        answers[signIn][principal] = [...accepted][0] ?? "refused";
      }
    }
    return answers;
  };

  test("when Core signs", async () => {
    const answers = await table(byCore);
    expect(answers).toEqual(EXPECTED);
  });

  test("when the application admits a call that somebody signed by hand", async () => {
    const answers = await table(byHand);
    expect(answers).toEqual(EXPECTED);
  });

  test("a call of a form that existed before costs as many queries as before", async () => {
    const meter = await meterSql();
    try {
      const counts: Record<string, number> = {};
      for (const [signIn, principal, count] of KNOWN_FORMS) {
        const [authority] = namings(principal);
        const call = { ...authority!, ...SIGN_INS[signIn] };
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
