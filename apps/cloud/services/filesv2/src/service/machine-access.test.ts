import { expect, test } from "bun:test";
import type { AccessSubject, RequestActor } from "@k2b/cloud/server";
import { type CallerName, callers, person } from "../../test/callers";
import { filesActor, testAuthority } from "../../test/files-call";
import {
  actingPerson,
  filesAuditActor,
  filesSubject,
  hasNoStorage,
  linkCredential,
  machineActor,
  principalMetadata,
} from "./machine-access";

const ACCOUNT = "20000000-0000-4000-8000-000000000001";
const KEY = "30000000-0000-4000-8000-000000000001";
const END = "2031-01-01T00:00:00.000Z";
const itself = { type: "service_account", serviceAccountId: ACCOUNT } as const;
const asPerson = { principalType: "user", principalId: person.id } as const;
const asAccount = { principalType: "service_account", principalId: ACCOUNT, serviceAccountId: ACCOUNT, delegatedUserId: null } as const;

/** What each caller gets. `grants`: the account uses what was shared with it. */
const answers: Record<
  CallerName,
  { person: boolean; grants: boolean; refused: boolean; subject: AccessSubject; stored: ReturnType<typeof principalMetadata> }
> = {
  "a person in the browser": {
    person: true,
    grants: false,
    refused: false,
    subject: { type: "user", userId: person.id },
    stored: asPerson,
  },
  "the Cloud app on a phone": {
    person: true,
    grants: false,
    refused: false,
    subject: { type: "user", userId: person.id },
    stored: asPerson,
  },
  "a program with all rights of a person": {
    person: true,
    grants: false,
    refused: false,
    subject: { type: "user", userId: person.id, delegatedByServiceAccountId: ACCOUNT },
    stored: { ...asAccount, delegatedUserId: person.id },
  },
  "a person's own account": { person: false, grants: false, refused: true, subject: itself, stored: asAccount },
  "an account of an object": { person: false, grants: false, refused: true, subject: itself, stored: asAccount },
  Code: { person: false, grants: true, refused: false, subject: itself, stored: asAccount },
  "a shared agent": { person: false, grants: true, refused: false, subject: itself, stored: asAccount },
  "an account of the organization": { person: false, grants: true, refused: false, subject: itself, stored: asAccount },
  "the account with which an app signs in": { person: false, grants: false, refused: true, subject: itself, stored: asAccount },
};
test.each(Object.entries(answers))("%s keeps its rights and the name in the history", (name, expected) => {
  const caller = callers[name as CallerName];
  const actor = filesActor(caller);
  expect({
    person: actingPerson(actor)?.id === person.id,
    grants: machineActor(actor),
    refused: hasNoStorage(testAuthority(caller)),
    subject: filesSubject(actor),
    stored: principalMetadata(actor),
  }).toEqual(expected);
  // The audit names an account by its technical name, and never by the title of a Code.
  expect(filesAuditActor(actor)).toEqual(
    expected.stored === asPerson
      ? { userId: person.id, uid: person.uid, provider: person.provider, roles: person.roles }
      : { uid: "technical-name", provider: "service_account" },
  );
});

const program = callers["an account of the organization"] as Extract<RequestActor, { kind: "service_account" }>;
/** Core passed the call on: the actor ends with this call, the sign-in behind it later. */
const relayed = (credentialKind: "api_key" | "oauth", signIn: { credentialExpiresAt?: string; oauthClientId?: string }): RequestActor => ({
  ...program,
  credentialId: credentialKind === "api_key" ? KEY : null,
  oauthClientId: signIn.oauthClientId,
  credentialExpiresAt: "2030-01-01T00:00:30.000Z",
  delegation: { kind: "invocation", callingAppId: "core", credentialKind, invocationId: "invocation", ...signIn },
});
test.each<[string, RequestActor, object]>([
  ["a key", program, { credentialId: KEY, oauthClientId: null, credentialExpiresAt: END }],
  [
    "a key without an end",
    { ...program, credentialExpiresAt: null },
    { credentialId: KEY, oauthClientId: null, credentialExpiresAt: null },
  ],
  [
    "a key that Core passed on",
    relayed("api_key", { credentialExpiresAt: END }),
    { credentialId: KEY, oauthClientId: null, credentialExpiresAt: END },
  ],
  [
    "a key without an end that Core passed on",
    relayed("api_key", {}),
    { credentialId: KEY, oauthClientId: null, credentialExpiresAt: null },
  ],
  [
    "OAuth that Core passed on",
    relayed("oauth", { credentialExpiresAt: END, oauthClientId: "client" }),
    { credentialId: null, oauthClientId: "client", credentialExpiresAt: END },
  ],
  [
    "OAuth whose end an older Core did not pass on",
    relayed("oauth", { oauthClientId: "client" }),
    { credentialId: null, oauthClientId: "client", credentialExpiresAt: "2030-01-01T00:00:30.000Z" },
  ],
])("a link of %s stores this sign-in and its end", (_name, caller, stored) => {
  expect(linkCredential(filesActor(caller))).toEqual({ scopes: ["read"], ...stored } as ReturnType<typeof linkCredential>);
});
test("a link of Code stores the limit of its account, because nobody signed in", () => {
  expect(linkCredential(filesActor(callers.Code)).scopes).toEqual(["read", "write"]);
});
test("a link of a key without a limit stores an empty list, which the key itself explains later", () => {
  expect(linkCredential(filesActor({ ...program, scopes: [], unscoped: true })).scopes).toEqual([]);
});
