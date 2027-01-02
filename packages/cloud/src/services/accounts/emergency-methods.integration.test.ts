import { afterAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as webAuthnServer from "@simplewebauthn/server";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { createDeviceActions } from "../../api/app-approval-actions";
import meRoutes from "../../api/me";
import {
  AppDevicePublicKeySchema,
  type AppDeviceRequest,
  appDeviceProofMessage,
  appPairingProofMessage,
} from "../../contracts/app-approval";
import { sql } from "../../runtime/clients";
import { createAppApprovalService } from "../app-approval";
import { resolveInvocationAuthority } from "../identity/invocation-actor";
import { mandates } from "../mandates";
import { makeModelsOnlyKey } from "../models-only-key.test-fixture";
import { resolveOAuthTokenActor } from "../oauth-tokens";
import { pairingSecret } from "../pairing-secret";
import { createPwaDeviceService } from "../pwa-devices";
import { serviceAccountCredentials } from "../service-account-credentials";
import { serviceAccounts } from "../service-accounts";
import { SessionAppDeviceInactiveError, session } from "../session";
import { requireConfirmedBrowserSignIn } from "../session/recent";
import { createTestAppSession, createTestSession } from "../session/session.test-fixture";
import * as settings from "../settings";
import * as webauthn from "../webauthn";
import { listUsableAdmins } from "./admin-guard";
import * as users from "./users";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("emergency_methods");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const origin = "https://cloud.example.test";
const cfg = { issuer: origin, appOrigin: "https://login.example.test", enabled: true, adminPairing: true };
const service = createAppApprovalService(
  undefined,
  async () => cfg,
  { publish: () => {}, wait: async () => {} },
  async () => 202,
);
const router = new Hono().route("/api/me", meRoutes);
const deviceActions = createDeviceActions((id) => id);
const phones = createPwaDeviceService({ publish: () => {}, wait: async () => {} });
const inRequest = async <T>(run: (c: Context) => Promise<T>): Promise<T> => {
  let result: T | undefined;
  let failure: unknown;
  const app = new Hono().post("/", async (c) => {
    try {
      result = await run(c);
    } catch (error) {
      failure = error;
    }
    return c.body(null, 204);
  });
  await app.request("/", { method: "POST" });
  if (failure) throw failure;
  return result!;
};
const unavailable = { ok: false, error: { code: "SIGN_IN_METHOD_UNAVAILABLE", status: 403 } };
const registration = {
  id: "Zml4dHVyZQ",
  rawId: "Zml4dHVyZQ",
  type: "public-key" as const,
  clientExtensionResults: {},
  response: { clientDataJSON: "e30", attestationObject: "e30", transports: [] },
};
const assertion = {
  id: "Zml4dHVyZQ",
  rawId: "Zml4dHVyZQ",
  type: "public-key" as const,
  clientExtensionResults: {},
  response: { clientDataJSON: "e30", authenticatorData: "e30", signature: "e30" },
};
const sign = async (key: CryptoKey, message: string) =>
  Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(message))).toString("base64url");
const deviceKeys = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: AppDevicePublicKeySchema.parse({ kty, crv, x, y }) };
};
const person = async (uid: string, provider = "local", marked = false) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,is_admin,emergency_admin)
    VALUES (${uid},${provider},'user',true,${marked}) RETURNING id`;
  const user = await users.get({ id: row!.id });
  if (!user) throw new Error("Missing fixture account");
  const token = await createTestSession(user.id, async () => {}, uid === "admin" && provider === "local" ? "admin_token" : "password");
  const [family] = await sql<{ sid: string }[]>`SELECT sid FROM auth.session_families WHERE user_id=${user.id}::uuid`;
  return { user, token, actor: { userId: user.id, sid: family!.sid, admin: true } };
};
const insertPasskey = (id: string) => sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
  VALUES (${id}::uuid,'Legacy key',${assertion.id},${Buffer.from([1, 2, 3])},'cloud.example.test')`;
const registrationProof = () =>
  spyOn(webAuthnServer, "verifyRegistrationResponse").mockResolvedValue({
    verified: true,
    registrationInfo: {
      fmt: "none",
      aaguid: "00000000-0000-0000-0000-000000000000",
      credential: { id: registration.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0 },
      credentialType: "public-key",
      attestationObject: new Uint8Array(),
      userVerified: true,
      credentialDeviceType: "singleDevice",
      credentialBackedUp: false,
      origin,
      rpID: "cloud.example.test",
    },
  });

suiteFor(
  "database",
  "valkey",
  "nats",
)("reserved account credential methods", () => {
  beforeEach(async () => {
    // Session freshness and protocol expiry use the same frozen instant as Postgres.
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
    await sql`TRUNCATE auth.users CASCADE`.simple();
    await sql`INSERT INTO oauth.clients(client_id,name,redirect_uris) VALUES('reserved-account-fixture','Fixture',ARRAY['https://client.example.test/callback'])
      ON CONFLICT (client_id) DO NOTHING`;
    await settings.set("app.url", origin);
    await settings.set("user.app_approval.enabled", true);
    await settings.set("user.app_approval.origin", cfg.appOrigin);
    await settings.set("security.rate_limit_per_second", 1000);
  });
  afterAll(() => setSystemTime());

  for (const kind of ["personal", "direct"] as const)
    test.each(["local", "ipa"] as const)(`API key creation follows reserved policy (${kind}, %s)`, async (provider) => {
      const owner = await person("admin", provider);
      const createDirect = async () => {
        const holder = await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: owner.user.id });
        if (!holder.ok) throw new Error(holder.error.message);
        return serviceAccountCredentials.createApiToken({ serviceAccountId: holder.data.id, name: "Direct fixture", scopes: null });
      };
      const result =
        kind === "personal"
          ? await serviceAccountCredentials.createUserApiToken({ user: owner.user, browserSignIn: owner.actor, name: "Fixture" })
          : await createDirect();
      expect(result.ok).toBe(provider === "ipa");
      if (!result.ok) expect(result).toMatchObject(unavailable);
    });

  for (const access of ["full", "only AI models"] as const)
    test.each(["local", "ipa"] as const)(
      `existing personal keys stay removable but follow live reserved policy (${access}, %s)`,
      async (provider) => {
        const owner = await person("ordinary", provider);
        const created = await serviceAccountCredentials.createUserApiToken({
          user: owner.user,
          browserSignIn: owner.actor,
          name: "Legacy",
        });
        if (!created.ok) throw new Error(created.error.message);
        if (access !== "full") await makeModelsOnlyKey(created.data);
        await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
        const authenticated = await serviceAccountCredentials.authenticateApiToken(created.data.token);
        expect(authenticated !== null).toBe(provider === "ipa");
        expect(
          (await resolveInvocationAuthority({
            sub: created.data.credential.serviceAccountId,
            principal_type: "service_account",
            access_subject_type: "user",
            access_subject_id: owner.user.id,
            credential_kind: "api_key",
            credential_id: created.data.credential.id,
            scopes: [],
            exp: Math.floor(Date.now() / 1000) + 60,
            act: { sub: "app:core" },
            jti: crypto.randomUUID(),
          })) !== null,
        ).toBe(provider === "ipa");
        expect(await serviceAccountCredentials.listForDelegatedUser({ userId: owner.user.id })).toHaveLength(1);
        const current = await users.get({ id: owner.user.id });
        if (!current) throw new Error("Missing fixture account");
        expect(
          (await serviceAccountCredentials.revokeForDelegatedUser({ user: current, credentialId: created.data.credential.id })).ok,
        ).toBe(true);
        expect(await serviceAccountCredentials.authenticateApiToken(created.data.token)).toBeNull();
      },
    );

  test.each(["local", "ipa"] as const)("existing OAuth access follows live reserved policy (%s)", async (provider) => {
    const owner = await person("admin", provider);
    const result = await resolveOAuthTokenActor({
      client_id: "reserved-account-fixture",
      id: owner.user.id,
      auth_epoch: 0,
      scope: "read admin",
    });
    expect(result !== null).toBe(provider === "ipa");
    expect(
      (await resolveInvocationAuthority({
        sub: owner.user.id,
        principal_type: "user",
        access_subject_type: "user",
        access_subject_id: owner.user.id,
        credential_kind: "oauth",
        scopes: ["read"],
        exp: Math.floor(Date.now() / 1000) + 60,
        act: { sub: "app:core" },
        jti: crypto.randomUUID(),
      })) !== null,
    ).toBe(provider === "ipa");
  });

  const mandateInput = (userId: string) => ({
    authority: { kind: "interactive" as const, userId },
    subject: { type: "user" as const, id: userId },
    ownerAppId: "spaces",
    workloadType: "report",
    workloadId: crypto.randomUUID(),
    policy: { version: 1, apps: ["spaces"], operations: ["capability.query:space.read"], actions: "deny" },
  });

  for (const method of ["create", "createPending"] as const)
    test.each(["local", "ipa"] as const)(`personal mandate creation follows reserved policy (${method}, %s)`, async (provider) => {
      const owner = await person("admin", provider);
      expect((await session.authenticate(owner.token))?.user.id).toBe(owner.user.id);
      const result = await mandates[method](mandateInput(owner.user.id));
      expect(result.ok).toBe(provider === "ipa");
      if (!result.ok) expect(result).toMatchObject(unavailable);
    });

  test.each(["local", "ipa"] as const)("pending personal mandate confirmation follows live reserved policy (%s)", async (provider) => {
    const owner = await person("ordinary", provider);
    const pending = await mandates.createPending(mandateInput(owner.user.id));
    if (!pending.ok) throw new Error(pending.error.message);
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    const result = await mandates.confirm({
      mandateId: pending.data.id,
      expectedRevision: pending.data.revision,
      authority: { kind: "workload", ownerAppId: "spaces" },
    });
    expect(result.ok).toBe(provider === "ipa");
    if (!result.ok) expect(result).toMatchObject(unavailable);
    expect((await mandates.get(pending.data.id))?.confirmedAt !== null).toBe(provider === "ipa");
  });

  test.each(["en", "de-CH"])("personal mandate API refuses neutrally in the request language (%s)", async (locale) => {
    const owner = await person("admin");
    const { authority: _authority, subject: _subject, ...input } = mandateInput(owner.user.id);
    const response = await router.request("/api/me/mandates", {
      method: "POST",
      headers: { Cookie: `session_token=${owner.token}`, "content-type": "application/json", "x-cloud-locale": locale },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
      message:
        locale === "en"
          ? "This sign-in method is unavailable for this account."
          : "Dieser Anmeldeweg ist für dieses Konto nicht verfügbar.",
    });
  });

  test.each(["local", "ipa"] as const)("existing personal mandate invocation follows live reserved policy (%s)", async (provider) => {
    const owner = await person("ordinary", provider);
    const created = await mandates.create(mandateInput(owner.user.id));
    if (!created.ok) throw new Error(created.error.message);
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    const reconfirmed = await mandates.confirm({
      mandateId: created.data.id,
      expectedRevision: created.data.revision,
      authority: { kind: "workload", ownerAppId: "spaces" },
    });
    expect(reconfirmed.ok).toBe(provider === "ipa");
    if (!reconfirmed.ok) expect(reconfirmed).toMatchObject(unavailable);
    expect(
      (await resolveInvocationAuthority({
        sub: owner.user.id,
        principal_type: "user",
        access_subject_type: "user",
        access_subject_id: owner.user.id,
        credential_kind: "mandate",
        mandate_id: created.data.id,
        mandate_revision: created.data.revision,
        workload_type: "report",
        workload_id: created.data.workloadId,
        scopes: [],
        exp: Math.floor(Date.now() / 1000) + 60,
        act: { sub: "app:core" },
        jti: crypto.randomUUID(),
      })) !== null,
    ).toBe(provider === "ipa");
  });

  test.each(["standalone", "agent"] as const)("reserved administrators can provision service-account mandates (%s)", async (kind) => {
    const owner = await person("admin");
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,created_by)
      VALUES ('Fixture',${kind},${owner.user.id}::uuid) RETURNING id`;
    const pending = await mandates.createPending({
      ...mandateInput(owner.user.id),
      authority: { kind: "admin", userId: owner.user.id },
      subject: { type: "service_account", id: account!.id },
    });
    if (!pending.ok) throw new Error(pending.error.message);
    expect(
      (
        await mandates.confirm({
          mandateId: pending.data.id,
          expectedRevision: pending.data.revision,
          authority: { kind: "workload", ownerAppId: "spaces" },
        })
      ).ok,
    ).toBe(true);
    expect(
      await resolveInvocationAuthority({
        sub: account!.id,
        principal_type: "service_account",
        access_subject_type: "service_account",
        access_subject_id: account!.id,
        credential_kind: "mandate",
        mandate_id: pending.data.id,
        mandate_revision: pending.data.revision,
        workload_type: "report",
        workload_id: pending.data.workloadId,
        scopes: [],
        exp: Math.floor(Date.now() / 1000) + 60,
        act: { sub: "app:core" },
        jti: crypto.randomUUID(),
      }),
    ).not.toBeNull();
  });

  test("reserved local SSH key edits are refused neutrally", async () => {
    const owner = await person("admin");
    const response = await router.request("/api/me", {
      method: "PATCH",
      headers: { Cookie: `session_token=${owner.token}`, "content-type": "application/json" },
      body: JSON.stringify({ ipa: { sshPublicKeys: ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyOnly fixture"] } }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
      message: "This sign-in method is unavailable for this account.",
    });
    expect(await users.update({ id: owner.user.id, data: { ipa: { sshPublicKeys: [] } } })).toMatchObject({
      ok: false,
      code: "SIGN_IN_METHOD_UNAVAILABLE",
      status: 403,
    });
    expect(await sql`SELECT user_id FROM auth.user_ipa_data WHERE user_id=${owner.user.id}::uuid`).toHaveLength(0);
  });

  test.each(["local", "ipa"] as const)("ordinary credential authentication keeps its statement budget (%s)", async (provider) => {
    const owner = await person("ordinary", provider);
    const created = await serviceAccountCredentials.createUserApiToken({ user: owner.user, browserSignIn: owner.actor, name: "Budget" });
    if (!created.ok) throw new Error(created.error.message);
    const payload = { client_id: "reserved-account-fixture", id: owner.user.id, auth_epoch: 0, scope: "read" };
    await serviceAccountCredentials.authenticateApiToken(created.data.token);
    await resolveOAuthTokenActor(payload);
    const meter = await meterSql();
    try {
      // Two credential reads, the live account projection, and account eligibility.
      expect(
        await meter.during(async () => {
          expect(await serviceAccountCredentials.authenticateApiToken(created.data.token)).not.toBeNull();
        }),
      ).toHaveLength(4);
      expect(
        await meter.during(async () => {
          expect(await resolveOAuthTokenActor(payload)).not.toBeNull();
        }),
      ).toHaveLength(2);
    } finally {
      await meter.close();
    }
  });

  test.each([false, true])("reserved passkey registration is refused at both boundaries (marker %s)", async (marked) => {
    const owner = await person("admin", "local", marked);
    expect(await webauthn.beginRegistration({ user: owner.user })).toMatchObject(unavailable);
    expect(
      await webauthn.finishRegistration({ user: owner.user, browserSignIn: owner.actor, name: "Laptop", response: registration }),
    ).toMatchObject(unavailable);
    expect(await sql`SELECT id FROM auth.webauthn_credentials`).toHaveLength(0);
  });

  test.each(["en", "de-CH"])("passkey API refuses neutrally in the request language (%s)", async (locale) => {
    const owner = await person("admin");
    for (const [path, body] of [
      ["start", {}],
      ["verify", { name: "Laptop", response: registration }],
    ] as const) {
      const response = await router.request(`/api/me/passkeys/registration/${path}`, {
        method: "POST",
        headers: { Cookie: `session_token=${owner.token}`, "content-type": "application/json", "x-cloud-locale": locale },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "SIGN_IN_METHOD_UNAVAILABLE",
        message:
          locale === "en"
            ? "This sign-in method is unavailable for this account."
            : "Dieser Anmeldeweg ist für dieses Konto nicht verfügbar.",
      });
    }
  });

  test.each(["ordinary", "admin"])("ordinary and directory accounts can register passkeys (%s)", async (uid) => {
    const owner = await person(uid, uid === "admin" ? "ipa" : "local");
    expect((await webauthn.beginRegistration({ user: owner.user })).ok).toBe(true);
    const proof = registrationProof();
    try {
      expect(
        (await webauthn.finishRegistration({ user: owner.user, browserSignIn: owner.actor, name: "Laptop", response: registration })).ok,
      ).toBe(true);
    } finally {
      proof.mockRestore();
    }
  });

  test("registration rereads identity after verification instead of trusting the supplied user", async () => {
    const owner = await person("ordinary");
    await webauthn.beginRegistration({ user: owner.user });
    // Keep browser evidence eligible so this test isolates the credential rule's own identity reread.
    await sql`UPDATE auth.session_families SET sign_in_method='admin_token' WHERE sid=${owner.actor.sid}::uuid`;
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    const proof = registrationProof();
    try {
      expect(
        await webauthn.finishRegistration({ user: owner.user, browserSignIn: owner.actor, name: "Laptop", response: registration }),
      ).toMatchObject(unavailable);
      expect(await sql`SELECT id FROM auth.webauthn_credentials`).toHaveLength(0);
    } finally {
      proof.mockRestore();
    }
  });

  test.each(["ordinary", "admin"])("passkey authentication remains available to ordinary and directory identities (%s)", async (uid) => {
    const owner = await person(uid, uid === "admin" ? "ipa" : "local");
    await insertPasskey(owner.user.id);
    const proof = spyOn(webAuthnServer, "verifyAuthenticationResponse").mockResolvedValue({
      verified: true,
      authenticationInfo: {
        credentialID: assertion.id,
        newCounter: 1,
        userVerified: true,
        credentialDeviceType: "singleDevice",
        credentialBackedUp: false,
        origin,
        rpID: "cloud.example.test",
      },
    });
    try {
      expect((await webauthn.finishAuthentication({ response: assertion })).ok).toBe(true);
    } finally {
      proof.mockRestore();
    }
  });

  test("authentication rechecks the identity after the cryptographic proof", async () => {
    const owner = await person("ordinary");
    await insertPasskey(owner.user.id);
    const proof = spyOn(webAuthnServer, "verifyAuthenticationResponse").mockImplementation(async () => {
      await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
      return {
        verified: true,
        authenticationInfo: {
          credentialID: assertion.id,
          newCounter: 1,
          userVerified: true,
          credentialDeviceType: "singleDevice",
          credentialBackedUp: false,
          origin,
          rpID: "cloud.example.test",
        },
      };
    });
    try {
      expect(await webauthn.finishAuthentication({ response: assertion })).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    } finally {
      proof.mockRestore();
    }
  });

  test.each(["passkey", "cloud_login"] as const)("issuance rechecks the reserved identity under the account lock (%s)", async (method) => {
    const owner = await person("admin");
    const app = new Hono().post("/issue", async (c) => {
      try {
        return c.json({ token: await session.create(c, owner.user.id, { method, notify: null }) });
      } catch (error) {
        if (!(error instanceof SessionAppDeviceInactiveError) && !(error instanceof HTTPException && error.status === 401)) throw error;
        return c.json({ rejected: true }, 401);
      }
    });
    expect((await app.request("/issue", { method: "POST" })).status).toBe(401);
    expect(await sql`SELECT sid FROM auth.session_families WHERE user_id=${owner.user.id}::uuid`).toHaveLength(1);
    // The existing browser session remains usable.
    expect((await session.authenticate(owner.token))?.user.id).toBe(owner.user.id);
  });

  test.each([false, true])("stored reserved credentials cannot authenticate or count as usable admins (marker %s)", async (marked) => {
    const owner = await person("admin", "local", marked);
    await insertPasskey(owner.user.id);
    const key = await deviceKeys();
    await sql`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,enrolled_by) VALUES (${crypto.randomUUID()}::uuid,${origin},${owner.user.id}::uuid,'Legacy device',${JSON.stringify(key.publicKey)}::text::jsonb,false,${owner.user.id}::uuid)`;
    const proof = spyOn(webAuthnServer, "verifyAuthenticationResponse");
    try {
      expect(await webauthn.finishAuthentication({ response: assertion })).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
      expect(proof).not.toHaveBeenCalled();
      expect(await listUsableAdmins(sql)).toEqual([]);
      const [stored] = await webauthn.listForUser({ userId: owner.user.id });
      expect((await webauthn.deleteForUser({ user: owner.user, id: stored!.id })).ok).toBe(true);
    } finally {
      proof.mockRestore();
    }
  });

  test.each([false, true])("reserved account cannot start its own or assisted pairing (marker %s)", async (marked) => {
    const owner = await person("admin", "local", marked);
    const helper = await person("helper");
    await expect(service.startPairing(owner.actor)).rejects.toMatchObject({ code: "SIGN_IN_METHOD_UNAVAILABLE", status: 403 });
    await expect(service.startPairing(helper.actor, owner.user.id)).rejects.toMatchObject({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
      status: 403,
    });
    expect(await sql`SELECT id FROM auth.app_pairings`).toHaveLength(0);
    // The reserved account can still administer an ordinary account.
    expect((await service.startPairing(owner.actor, helper.user.id)).pairingId).toBeString();
  });

  test("pairing claimed before identity conversion cannot be confirmed afterwards", async () => {
    const owner = await person("ordinary");
    const pairing = await service.startPairing(owner.actor);
    const key = await deviceKeys();
    const claim = { pairingId: pairing.pairingId, secret: pairing.secret, publicKey: key.publicKey, name: "Phone" };
    const claimed = await service.claimPairing({ ...claim, signature: await sign(key.privateKey, appPairingProofMessage(origin, claim)) });
    // Isolate pairing eligibility from the separate recent-browser provenance rule.
    await sql`UPDATE auth.session_families SET sign_in_method='admin_token' WHERE sid=${owner.actor.sid}::uuid`;
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    await expect(service.confirmPairing(owner.actor, pairing.pairingId, claimed.comparison)).rejects.toMatchObject({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
    });
    expect(await sql`SELECT id FROM auth.app_devices`).toHaveLength(0);
  });

  test("a pending pairing cannot be claimed after identity conversion", async () => {
    const owner = await person("ordinary");
    const pairing = await service.startPairing(owner.actor);
    const key = await deviceKeys();
    const claim = { pairingId: pairing.pairingId, secret: pairing.secret, publicKey: key.publicKey, name: "Phone" };
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    await expect(
      service.claimPairing({ ...claim, signature: await sign(key.privateKey, appPairingProofMessage(origin, claim)) }),
    ).rejects.toMatchObject({ code: "SIGN_IN_METHOD_UNAVAILABLE" });
  });

  test("a directory identity with the same uid can pair and request app sign-in", async () => {
    const owner = await person("admin", "ipa");
    const pairing = await service.startPairing(owner.actor);
    const key = await deviceKeys();
    const claim = { pairingId: pairing.pairingId, secret: pairing.secret, publicKey: key.publicKey, name: "Phone" };
    const claimed = await service.claimPairing({ ...claim, signature: await sign(key.privateKey, appPairingProofMessage(origin, claim)) });
    expect(await service.confirmPairing(owner.actor, pairing.pairingId, claimed.comparison)).toMatchObject({
      deviceId: claimed.deviceId,
      approval: null,
    });
    const login = await service.startLogin("admin", "freeipa");
    expect((await sql`SELECT user_id FROM auth.app_logins WHERE id=${login.requestId}::uuid`)[0]?.user_id).toBe(owner.user.id);
  });

  test("legacy devices cannot approve or redeem sign-in for a reserved account", async () => {
    const owner = await person("ordinary");
    const key = await deviceKeys();
    const [device] = await sql<{ id: string }[]>`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,enrolled_by)
      VALUES (${crypto.randomUUID()}::uuid,${origin},${owner.user.id}::uuid,'Legacy device',${JSON.stringify(key.publicKey)}::text::jsonb,false,${owner.user.id}::uuid) RETURNING id`;
    const pending = await service.startLogin(owner.user.uid, "login");
    const approved = await service.startLogin(owner.user.uid, "login");
    const command = async (requestId: string) => {
      const [login] = await sql<
        { challenge: string; comparison: string }[]
      >`SELECT challenge,comparison FROM auth.app_logins WHERE id=${requestId}::uuid`;
      const payload = {
        issuer: origin,
        deviceId: device!.id,
        jti: crypto.randomUUID(),
        issuedAt: Math.floor(Date.now() / 1000),
        expiresAt: Math.floor(Date.now() / 1000) + 60,
        command: {
          operation: "decide" as const,
          requestId,
          challenge: login!.challenge,
          comparison: login!.comparison,
          decision: "approve" as const,
        },
      };
      return service.deviceCommand(
        { proof: payload, signature: await sign(key.privateKey, appDeviceProofMessage(payload)) },
        deviceActions,
      );
    };
    await command(approved.requestId);
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    await expect(command(pending.requestId)).rejects.toMatchObject({ code: "SIGN_IN_METHOD_UNAVAILABLE" });
    await expect(service.consumeLogin(approved.requestId, approved.browserSecret)).rejects.toMatchObject({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
    });
    const decoy = await service.startLogin("admin", "login");
    expect((await sql`SELECT user_id FROM auth.app_logins WHERE id=${decoy.requestId}::uuid`)[0]?.user_id).toBeNull();
  });

  for (const identityOnly of [false, true])
    test.each(["passkey", "cloud_login", "password", "unknown"] as const)(
      `old reserved web sessions end (identityOnly=${identityOnly}, %s)`,
      async (method) => {
        const owner = await person("ordinary");
        const token =
          method === "unknown" ? owner.token : await inRequest((c) => session.create(c, owner.user.id, { method, notify: null }));
        if (method === "unknown") await sql`UPDATE auth.session_families SET sign_in_method=NULL WHERE user_id=${owner.user.id}::uuid`;
        await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
        expect(await (identityOnly ? session.authenticateUserId(token) : session.authenticate(token))).toBeNull();
        expect(
          await sql`SELECT sid FROM auth.session_families WHERE user_id=${owner.user.id}::uuid AND revocation_reason='reserved_account_policy'`,
        ).toHaveLength(1);
      },
    );

  test("token sessions survive validation and session-family copying", async () => {
    const owner = await person("admin");
    expect(await session.authenticateUserId(owner.token)).not.toBeNull();
    expect((await session.authenticate(owner.token))?.user.id).toBe(owner.user.id);
    const live = await session.authenticate(owner.token);
    const { kept } = await session.endOtherSignIns(owner.user.id, {
      keep: { sid: owner.actor.sid, authEpoch: live!.data.authEpoch },
      reason: "sign_out_others",
    });
    expect(kept).not.toBeNull();
    expect((await session.authenticate(kept!.token))?.user.id).toBe(owner.user.id);
  });

  for (const provider of ["local", "ipa"] as const)
    test.each([null, "passkey", "admin_token"] as const)(
      `recent browser confirmation checks reserved session provenance (${provider}, %s)`,
      async (method) => {
        const owner = await person("admin", provider);
        await sql`UPDATE auth.session_families SET sign_in_method=${method} WHERE sid=${owner.actor.sid}::uuid`;
        // Call the service boundary without first validating a browser token.
        const confirmation = sql.begin((tx) =>
          requireConfirmedBrowserSignIn(tx, owner.actor, (code) => {
            throw new Error(code);
          }),
        );
        if (provider === "ipa" || method === "admin_token") await expect(confirmation).resolves.toMatchObject({ id: owner.user.id });
        else await expect(confirmation).rejects.toThrow("REAUTHENTICATE");
      },
    );

  test("reserved mobile pairing is blocked, but assisting an ordinary account remains available", async () => {
    const owner = await person("admin");
    const helper = await person("helper");
    await expect(phones.startPairing(owner.actor)).rejects.toMatchObject({ code: "ACCOUNT_BLOCKED" });
    await expect(phones.startUserPairing(helper.actor, owner.user.id)).rejects.toMatchObject({ code: "ACCOUNT_BLOCKED" });
    expect((await phones.startUserPairing(owner.actor, helper.user.id)).id).toBeString();
  });

  test("a directory account with the reserved name retains mobile pairing and sessions", async () => {
    const owner = await person("admin", "ipa");
    const pairing = await phones.startPairing(owner.actor);
    const claimed = await phones.claimPairing({ secret: pairing.secret, platform: "ios" });
    await phones.confirmPairing(owner.actor, pairing.id, claimed.code);
    const completed = await inRequest((c) =>
      phones.completePairing(c, {
        completionSecret: claimed.completionSecret,
        deviceKey: null,
        appSession: null,
        webUserId: null,
        notify: async () => {},
      }),
    );
    expect(completed.state).toBe("paired");
    if (completed.state !== "paired" || !completed.credentials) throw new Error("Missing app credentials");
    expect((await session.authenticate(completed.credentials.sessionToken))?.user.id).toBe(owner.user.id);
  });

  test.each(["claim", "confirm", "complete", "waiting", "assisted", "decide"] as const)(
    "old mobile pairings recheck the account (%s)",
    async (stage) => {
      const owner = await person("ordinary");
      const helper = await person("helper");
      const assisted = stage === "assisted" || stage === "decide";
      const actor = assisted ? helper.actor : owner.actor;
      const pairing = assisted ? await phones.startUserPairing(actor, owner.user.id) : await phones.startPairing(actor);
      const claim = () => phones.claimPairing({ secret: pairing.secret, platform: "ios" });
      const claimed = stage === "claim" ? null : await claim();
      if (stage === "complete" || assisted) await phones.confirmPairing(actor, pairing.id, claimed!.code);
      const complete = () =>
        inRequest((c) =>
          phones.completePairing(c, {
            completionSecret: claimed!.completionSecret,
            deviceKey: null,
            appSession: null,
            webUserId: null,
            notify: async () => {},
          }),
        );
      const confirmation = stage === "decide" ? await complete() : null;
      await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
      const attempt =
        stage === "claim"
          ? claim()
          : stage === "confirm"
            ? phones.confirmPairing(actor, pairing.id, claimed!.code)
            : stage === "decide" && confirmation?.state === "confirmation_required"
              ? phones.decidePairing(claimed!.completionSecret, { confirmationToken: confirmation.confirmationToken, decision: "confirm" })
              : complete();
      await expect(attempt).rejects.toMatchObject({ code: "ACCOUNT_BLOCKED" });
      expect(await sql`SELECT id FROM auth.pwa_devices`).toHaveLength(0);
    },
  );

  test("an existing mobile device cannot renew or issue another reserved session", async () => {
    const owner = await person("ordinary");
    const phone = await createTestAppSession(owner.user.id);
    const secret = pairingSecret.create();
    await sql`UPDATE auth.pwa_devices SET secret_hash=${pairingSecret.hash(secret)} WHERE id=${phone.deviceId}::uuid`;
    const appSession = await session.authenticate(phone.token);
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    for (const live of [appSession, null]) {
      expect(await inRequest((c) => phones.renew(c, { deviceKey: `${phone.deviceId}.${secret}`, appSession: live }))).toEqual({
        outcome: "blocked",
      });
    }
    await expect(
      inRequest((c) =>
        session.issueInTransaction(c, async (_tx, issue) => {
          await issue(owner.user.id, { ttlSeconds: 86400, pwaDeviceId: phone.deviceId });
        }),
      ),
    ).rejects.toBeInstanceOf(HTTPException);
    expect(await session.authenticate(phone.token)).toBeNull();
  });

  test("reserved accounts revoke legacy Cloud Login devices directly, including pending requests", async () => {
    const owner = await person("ordinary");
    const key = await deviceKeys();
    const [device] = await sql<{ id: string }[]>`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,enrolled_by)
      VALUES (${crypto.randomUUID()}::uuid,${origin},${owner.user.id}::uuid,'Legacy device',${JSON.stringify(key.publicKey)}::text::jsonb,false,${owner.user.id}::uuid) RETURNING id`;
    expect(await service.mutateDevice(owner.actor, device!.id)).toMatchObject({ state: "pending" });
    await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
    const token = await createTestSession(owner.user.id, async () => {}, "admin_token");
    const live = await session.authenticate(token);
    expect(await service.mutateDevice({ ...owner.actor, sid: live!.data.sid }, device!.id)).toEqual({ state: "revoked" });
    expect(await sql`SELECT id FROM auth.app_devices WHERE revoked_at IS NULL`).toHaveLength(0);
    expect(await sql`SELECT id FROM auth.app_device_changes WHERE state='pending'`).toHaveLength(0);
  });

  test.each(["change", "action"] as const)(
    "reserved device commands stop before changing state or loading actions (%s)",
    async (operation) => {
      const owner = await person("ordinary");
      const key = await deviceKeys();
      const [device] = await sql<{ id: string }[]>`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,enrolled_by)
      VALUES (${crypto.randomUUID()}::uuid,${origin},${owner.user.id}::uuid,'Legacy device',${JSON.stringify(key.publicKey)}::text::jsonb,false,${owner.user.id}::uuid) RETURNING id`;
      const pending = await service.mutateDevice(owner.actor, device!.id);
      if (pending?.state !== "pending") throw new Error("Missing change fixture");
      await sql`UPDATE auth.users SET uid='admin' WHERE id=${owner.user.id}::uuid`;
      const command: AppDeviceRequest["proof"]["command"] =
        operation === "action"
          ? { operation, actionId: crypto.randomUUID() }
          : { operation, changeId: pending.changeId, kind: "revoke", targetId: device!.id, endSessions: true, decision: "approve" };
      const proof = {
        issuer: origin,
        deviceId: device!.id,
        jti: crypto.randomUUID(),
        issuedAt: Math.floor(Date.now() / 1000),
        expiresAt: Math.floor(Date.now() / 1000) + 60,
        command,
      };
      const view = spyOn(deviceActions, "view");
      try {
        await expect(
          service.deviceCommand({ proof, signature: await sign(key.privateKey, appDeviceProofMessage(proof)) }, deviceActions),
        ).rejects.toMatchObject({ code: "SIGN_IN_METHOD_UNAVAILABLE" });
        expect(view).not.toHaveBeenCalled();
        expect(await sql`SELECT id FROM auth.app_devices WHERE revoked_at IS NULL`).toHaveLength(1);
        expect(await sql`SELECT id FROM auth.app_device_changes WHERE state='pending'`).toHaveLength(1);
      } finally {
        view.mockRestore();
      }
    },
  );
});
