import { afterEach, expect, spyOn, test } from "bun:test";
import * as gateway from "../../ai/gateway";
import { AI_INFERENCE_SCOPE } from "../../contracts/shared";
import { type AuthenticatedServiceAccountCredential, serviceAccountCredentials } from "../service-account-credentials";
import { buildProjectedUser } from "../session/user";
import { type AiGatewayCaller, authenticateAiGateway } from "./ai-gateway-auth";

const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", uid: "anna", provider: "local", profile: "user" });
const token = "cld_0123456789abcdef01234567_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ofPerson: AuthenticatedServiceAccountCredential = {
  serviceAccount: {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Dictation",
    kind: "user_delegated",
    status: "active",
    delegatedUserId: user.id,
    owner: { kind: "person", userId: user.id },
    access: "owner",
    managedBy: null,
    appId: null,
    resourceId: null,
    resourceType: null,
    createdAt: "2026-10-11T00:00:00Z",
    createdBy: user.id,
  },
  credential: {
    id: "33333333-3333-4333-8333-333333333333",
    serviceAccountId: "22222222-2222-4222-8222-222222222222",
    name: "Dictation",
    kind: "api_token",
    status: "active",
    state: "active",
    scopes: null,
    tokenPrefix: "0123456789abcdef01234567",
    expiresAt: null,
    lastUsedAt: null,
    createdBy: user.id,
    createdAt: "2026-10-11T00:00:00Z",
    revokedAt: null,
    revokedBy: null,
  },
  delegatedUser: user,
};
const { serviceAccount, credential } = ofPerson;
const caller = (subject: AiGatewayCaller["subject"]): AiGatewayCaller => ({
  subject,
  serviceAccountId: serviceAccount.id,
  credentialId: credential.id,
});
const spies: { mockRestore(): void }[] = [];
const holds = (answer: AuthenticatedServiceAccountCredential | null) => {
  const spy = spyOn(serviceAccountCredentials, "authenticateApiToken").mockResolvedValue(answer);
  spies.push(spy);
  return spy;
};
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("a key with all rights of a person uses the models of the person", async () => {
  holds(ofPerson);
  expect(await authenticateAiGateway(token)).toEqual(caller({ type: "user", userId: user.id }));
});

test("a key with rights of its own uses them only while the person admits the account", async () => {
  holds({ ...ofPerson, delegatedUser: null, serviceAccount: { ...serviceAccount, access: "own" } });
  const admits = spyOn(gateway, "aiGatewayAdmits").mockResolvedValue(true);
  spies.push(admits);
  expect(await authenticateAiGateway(token)).toEqual(caller({ type: "user", userId: user.id }));
  expect(admits.mock.calls).toEqual([[user.id, serviceAccount.id]]);
  admits.mockResolvedValue(false);
  expect(await authenticateAiGateway(token)).toBeNull();
});

test.each(["standalone", "agent"] as const)(
  "an account of the organization (%s) uses its own models, not those of its creator",
  async (kind) => {
    holds({
      ...ofPerson,
      delegatedUser: null,
      serviceAccount: { ...serviceAccount, kind, delegatedUserId: null, owner: { kind: "organization" }, access: "own" },
    });
    expect(await authenticateAiGateway(token)).toEqual(caller({ type: "service_account", serviceAccountId: serviceAccount.id }));
  },
);

test("nothing else opens the models", async () => {
  const lookup = holds(null);
  const admits = spyOn(gateway, "aiGatewayAdmits").mockResolvedValue(true);
  spies.push(admits);
  const refused: [string, AuthenticatedServiceAccountCredential | null][] = [
    ["an unknown key", null],
    ["a key from before, only for AI models", { ...ofPerson, credential: { ...credential, scopes: [AI_INFERENCE_SCOPE] } }],
    ["a key from before with scopes", { ...ofPerson, credential: { ...credential, scopes: ["read", "write", "admin"] } }],
    ["a key that allows nothing", { ...ofPerson, credential: { ...credential, scopes: [] } }],
    ["a revoked key", { ...ofPerson, credential: { ...credential, status: "revoked" } }],
    ["the key of another account", { ...ofPerson, credential: { ...credential, serviceAccountId: user.id } }],
    ["a disabled account", { ...ofPerson, serviceAccount: { ...serviceAccount, status: "disabled" } }],
    ["another person", { ...ofPerson, serviceAccount: { ...serviceAccount, owner: { kind: "person", userId: "another" } } }],
    ["a missing person", { ...ofPerson, delegatedUser: null }],
    ["an expired person", { ...ofPerson, delegatedUser: { ...user, accountExpires: "2000-01-01T00:00:00Z" } }],
    [
      "the account of an object",
      {
        ...ofPerson,
        delegatedUser: null,
        serviceAccount: {
          ...serviceAccount,
          kind: "resource_bound",
          delegatedUserId: null,
          owner: { kind: "resource", ref: { type: "spaces.space", id: "one" } },
          access: "own",
        },
      },
    ],
    [
      "an account that an app keeps for a person",
      { ...ofPerson, delegatedUser: null, serviceAccount: { ...serviceAccount, access: "own", managedBy: { appId: "core", for: null } } },
    ],
  ];
  for (const [who, answer] of refused) {
    lookup.mockResolvedValue(answer);
    expect(await authenticateAiGateway(token), who).toBeNull();
  }
  lookup.mockClear();
  for (const other of [null, undefined, "", "session-token", "ey.invalid.oauth"]) expect(await authenticateAiGateway(other)).toBeNull();
  expect(lookup).not.toHaveBeenCalled();
});
