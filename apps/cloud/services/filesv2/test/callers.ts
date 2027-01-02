import type { InvocationProvenance, RequestActor } from "@k2b/cloud/server";
import { testActor } from "./files-call";

if (testActor.kind !== "user") throw new Error("Expected a person");
export const person = testActor.user;
const personal = { kind: "person", userId: person.id } as const;
const appOf = (id: string) => ({ kind: "resource", ref: { type: "cloud.app", id } }) as const;

/** With the title of a Code, which only a sign-in fills. */
type ServiceAccount = Extract<RequestActor, { kind: "service_account" }>["serviceAccount"];
const account = (facts: Pick<ServiceAccount, "owner" | "access" | "managedBy"> & Partial<ServiceAccount>): ServiceAccount => ({
  id: "20000000-0000-4000-8000-000000000001",
  name: "technical-name",
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00Z",
  ...facts,
});
const program = (serviceAccount: ServiceAccount): RequestActor => ({
  kind: "service_account",
  serviceAccount,
  delegatedUser: null,
  scopes: ["read"],
  credentialId: "30000000-0000-4000-8000-000000000001",
  credentialExpiresAt: "2031-01-01T00:00:00.000Z",
});
const mandate: InvocationProvenance = {
  kind: "invocation",
  callingAppId: "core",
  credentialKind: "mandate",
  invocationId: "invocation",
  mandateId: "40000000-0000-4000-8000-000000000001",
  mandateRevision: 2,
};

/** Every kind of caller whose answers must stay as they are. */
export const callers = {
  "a person in the browser": testActor,
  "the Cloud app on a phone": { ...testActor, sessionKind: "app" },
  "a program with all rights of a person": {
    ...program(account({ owner: personal, access: "owner", managedBy: null })),
    delegatedUser: person,
  } as RequestActor,
  "a person's own account": program(account({ owner: personal, access: "own", managedBy: null })),
  "an account of an object": program(
    account({
      owner: { kind: "resource", ref: { type: "contacts.book", id: "book" } },
      access: "own",
      managedBy: null,
      appId: "contacts",
      resourceType: "book",
      resourceId: "book",
    }),
  ),
  Code: {
    kind: "service_account",
    serviceAccount: account({
      title: "Private title",
      owner: { kind: "resource", ref: { type: "contacts.book", id: "book" } },
      access: "own",
      managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
    }),
    delegatedUser: null,
    scopes: ["read", "write"],
    credentialExpiresAt: "2031-01-01T00:00:00.000Z",
    delegation: mandate,
  },
  "an account of the organization": program(account({ owner: { kind: "organization" }, access: "own", managedBy: null })),
  "the account with which an app signs in": program(
    account({
      owner: appOf("contacts"),
      access: "own",
      managedBy: { appId: "contacts", for: null },
      appId: "contacts",
      resourceType: "cloud.app",
      resourceId: "contacts",
    }),
  ),
} satisfies Record<string, RequestActor>;
export type CallerName = keyof typeof callers;
