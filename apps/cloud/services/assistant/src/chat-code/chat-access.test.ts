import { afterEach, expect, mock, spyOn, test } from "bun:test";
import * as ai from "@k2b/cloud/ai";
import type { ServiceAccount } from "@k2b/cloud/services";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { requireToolChat } from "./chat-access";
import type { ArtifactIdentity } from "./identity";
import { testIdentity } from "./test-identity";

useUnitClients();
afterEach(() => mock.restore());

test("only a person, also in the Cloud app or through a program they connected, reaches a chat of the Assistant from Code; no service account does", async () => {
  const owner = testIdentity("11111111-1111-4111-8111-111111111111");
  const chat: NonNullable<Awaited<ReturnType<typeof ai.aiConversations.getConversation>>> = {
    id: "22222222-2222-4222-8222-222222222222",
    shortId: "abcdef",
    title: "Test",
    titleSource: "user",
    description: "",
    descriptionSource: "user",
    keywords: [],
    pinnedAt: null,
    done: null,
    isDone: false,
    lastUsedAt: "2030-01-01T00:00:00.000Z",
    archivedAt: null,
    runStatus: "idle",
    runError: null,
    unreadCompletion: false,
    projectId: null,
    draft: { content: [], revision: 1, updatedAt: null },
    createdByUserId: owner.user.id,
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
  };
  const read = spyOn(ai.aiConversations, "getConversation").mockResolvedValue(chat);
  const account = {
    id: "44444444-4444-4444-8444-444444444444",
    name: "Report",
    kind: "standalone",
    status: "active",
    delegatedUserId: null,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2030-01-01T00:00:00Z",
    owner: { kind: "organization" },
    access: "own",
    managedBy: null,
  } satisfies ServiceAccount;
  type Who = Pick<ArtifactIdentity, "actor" | "accessSubject">;
  const person = (rest: { sessionKind?: "app"; oauthScopes?: string[] } = {}): Who => ({
    actor: { kind: "user", user: owner.user, ...rest },
    accessSubject: owner.accessSubject,
  });
  const program = (facts: Partial<ServiceAccount>, allRights = false): Who => ({
    actor: {
      kind: "service_account",
      serviceAccount: { ...account, ...facts },
      delegatedUser: allRights ? owner.user : null,
      scopes: ["read", "write", "admin"],
    },
    accessSubject: allRights
      ? { type: "user", userId: owner.user.id, delegatedByServiceAccountId: account.id }
      : { type: "service_account", serviceAccountId: account.id },
  });
  const ofPerson = { kind: "person", userId: owner.user.id } as const;
  const ofObject = { kind: "resource", ref: { type: "inventory.item", id: "made-up" } } as const;
  const rows: [string, Who, "opens" | "ACCESS_DENIED"][] = [
    ["a person in the browser", person(), "opens"],
    ["the Cloud app on a phone", person({ sessionKind: "app" }), "opens"],
    ["a program that a person connected", person({ oauthScopes: ["write"] }), "opens"],
    [
      "a program with all rights of a person",
      program({ kind: "user_delegated", delegatedUserId: owner.user.id, owner: ofPerson, access: "owner" }, true),
      "ACCESS_DENIED",
    ],
    ["a person's own account", program({ kind: null, owner: ofPerson }), "ACCESS_DENIED"],
    ["the account of an object", program({ kind: "resource_bound", owner: ofObject }), "ACCESS_DENIED"],
    [
      "Code",
      program({ kind: "code", owner: ofObject, managedBy: { appId: "core", for: { type: "core.code", id: "made-up" } } }),
      "ACCESS_DENIED",
    ],
    ["an account of the organization", program({}), "ACCESS_DENIED"],
    [
      "the account with which an app signs in",
      program({
        kind: "resource_bound",
        appId: "inventory",
        resourceType: "cloud.app",
        resourceId: "inventory",
        owner: { kind: "resource", ref: { type: "cloud.app", id: "inventory" } },
      }),
      "ACCESS_DENIED",
    ],
  ];
  for (const [who, identity, expected] of rows) {
    read.mockClear();
    const answer = await requireToolChat(chat.id, identity, "code_run").then(
      () => "opens",
      (error) => error.code,
    );
    expect({ who, answer }).toEqual({ who, answer: expected });
    // The chat is read as this person, and not at all for a program.
    expect(read.mock.calls, who).toEqual(expected === "opens" ? [[{ conversationId: chat.id, ownerUserId: owner.user.id }]] : []);
  }
});
