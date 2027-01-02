import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import {
  type AiConversation,
  AiResourceCredentialError,
  type AiSkill,
  AiSkillAppForbiddenError,
  type AiStoredMessage,
  aiConversations,
  aiSkills,
} from "@k2b/cloud/ai";
import { assertResourceOpenLink, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  CapabilityActionCallReviewSchema,
  type CapabilityActionDefinition,
  CapabilityActionReviewSchema,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  capabilityResultSchema,
  type User,
} from "@k2b/cloud/contracts";
import * as accessService from "@k2b/cloud/server";
import { accessRevision, type RequestAuthority } from "@k2b/cloud/server";
import { accountsAppService, audit } from "@k2b/cloud/services";
import { err } from "@k2b/stdlib";
import { aiCapabilities } from "./capabilities";

const user: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "assistant-capabilities",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Assistant",
  sn: "User",
  displayName: "Assistant User",
  mail: "assistant@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

const authority: RequestAuthority = {
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "session",
  scopes: [],
};
const context: CapabilityExecutionContext = {
  authority,
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  user,
  locale: "en",
  requestId: "core-capability-test-request",
  target: { type: "core.ai.skill", id: "sKp234" },
  origin: "assistant",
  signal: new AbortController().signal,
};

const idempotentContext: CapabilityExecutionContext = { ...context, idempotencyKey: "core-capability-test-key" };

const chat: AiConversation = {
  id: "22222222-2222-4222-8222-222222222222",
  shortId: "cHt234",
  title: "Release planning",
  titleSource: "user",
  description: "Plan the next Cloud release.",
  descriptionSource: "auto",
  keywords: ["release", "cloud"],
  pinnedAt: null,
  archivedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: "2026-08-04T13:00:00.000Z",
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  createdAt: "2026-08-04T12:00:00.000Z",
  updatedAt: "2026-08-04T13:00:00.000Z",
};

const skill: AiSkill = {
  source: null,
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  shortId: "sKp234",
  name: "weekly-status",
  description: "Create a concise weekly status report when the user asks for a progress summary.",
  instructions: "Summarize wins, blockers, and next steps.",
  extraFrontmatter: {},
  references: [{ path: "references/style.md", content: "Keep the report concise." }],
  permission: "admin",
  enabled: true,
  revision: 1,
  manualOnly: false,
  referenceCount: 1,
  createdAt: chat.createdAt,
  updatedAt: chat.updatedAt,
};

const storedMessage = (seq: number, message: AiStoredMessage["message"], overrides: Partial<AiStoredMessage> = {}): AiStoredMessage => ({
  id: `${seq.toString().padStart(8, "0")}-0000-4000-8000-000000000000`,
  shortId: `mSg23${seq + 1}`,
  conversationId: chat.id,
  seq,
  kind: "message",
  message,
  loopId: null,
  modelId: null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: null,
  meta: null,
  createdAt: `2026-08-04T12:00:0${seq}.000Z`,
  ...overrides,
});

beforeEach(() => {
  setSystemTime(new Date("2026-04-07T09:00:00.000Z"));
  // Whoever reads the chat of this file may also write there.
  spyOn(aiConversations, "getConversationToUse").mockResolvedValue({ ok: true, conversation: chat });
});
afterEach(() => {
  mock.restore();
  setSystemTime();
});

describe("Core AI capabilities", () => {
  test("recipient discovery preserves actor visibility and returns directly usable principals", async () => {
    const list = spyOn(accountsAppService.entity, "list").mockResolvedValue({
      items: [{ kind: "user", user }],
      page: 2,
      perPage: 1,
      hasNext: true,
      total: 3,
    });
    const result = await aiCapabilities.queries["entities.search"].run(
      { query: "Assistant", types: ["user"], cursor: "2", limit: 1 },
      context,
    );
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider },
        pagination: { page: 2, perPage: 1 },
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: { data: [{ principal: { type: "user", userId: user.id }, label: user.displayName }], page: { nextCursor: "3" } },
    });
  });

  test("Skill access changes require a fresh review and pass the exact grant revision to the owning service", async () => {
    spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);
    const grants = [
      {
        id: "AbC234",
        shortId: "AbC234",
        principal: { type: "user" as const, userId: user.id },
        permission: "admin" as const,
        createdAt: "",
      },
    ];
    spyOn(aiSkills, "listAccess").mockResolvedValue(grants);
    const update = spyOn(aiSkills, "updateAccess").mockResolvedValue(true);
    const refusal = spyOn(aiSkills, "grantRefusal").mockResolvedValue(null);
    spyOn(accessService, "resolveDisplayNames").mockImplementation(async (entries) =>
      entries.map((entry) => ({ ...entry, displayName: "Alice Example" })),
    );
    const operation = aiCapabilities.actions["ai.skill.access.change"];
    const input = {
      accessId: "AbC234",
      permission: "read" as const,
      expectedAccessRevision: accessRevision(grants),
    };
    const manifest = compileCapabilityManifest("core", aiCapabilities);
    expect(manifest.policies?.["ai.skill.access.change"]).toEqual({ ask: "changes_access" });
    expect(manifest.actions.find((action) => action.localId === "ai.skill.access.change")?.approval).toBeUndefined();
    const question = async (change: Parameters<typeof operation.review>[0], locale = "en") => {
      const review = await operation.review(change, { ...context, locale });
      if (!review.ok) throw new Error(review.error.message);
      const data = CapabilityActionCallReviewSchema.parse(review.data);
      expect(data.ask).toBe("changes_access");
      return data.consequences![0]!.text.replace(/\{(\w+)\}/g, (_, key: string) => {
        const slot = data.consequences![0]!.slots?.[key];
        if (slot?.kind === "person") return slot.people.map(({ name }) => name).join(", ");
        return slot?.kind === "text" ? slot.value : `{${key}}`;
      });
    };
    expect(await question(input)).toBe("Access changes for Alice Example: View instead of Manage.");
    expect(await question({ ...input, permission: null }, "de")).toBe("Dieser Zugriff endet für Alice Example: Verwalten.");
    const newGrant = { permission: "write" as const, expectedAccessRevision: input.expectedAccessRevision };
    expect(await question({ ...newGrant, principal: { type: "authenticated" } })).toBe(
      "New access for everyone who is signed in, including guests: Edit.",
    );
    expect(await question({ ...newGrant, principal: { type: "group", groupId: user.id } })).toBe(
      "New access for group Alice Example: Edit.",
    );
    const account = { type: "service_account" as const, serviceAccountId: user.id };
    expect(await question({ ...newGrant, principal: account }, "de")).toBe("Neuer Zugriff für Dienstkonto Alice Example: Bearbeiten.");
    // A new grant that the share itself would refuse is refused before anybody is asked. A change of a grant has no new recipient.
    expect(refusal).toHaveBeenCalledTimes(3);
    expect(refusal).toHaveBeenLastCalledWith(skill.id, { ...context, locale: "de" }, { principal: account, permission: "write" });
    refusal.mockResolvedValueOnce({ ok: false, error: err.forbidden("This account cannot get access.") });
    expect(await operation.review({ ...newGrant, principal: account }, context)).toMatchObject({
      ok: false,
      error: { message: "This account cannot get access." },
    });
    expect(await operation.review({ ...input, expectedAccessRevision: "0".repeat(64) }, context)).toMatchObject({ ok: false });
    expect(update).not.toHaveBeenCalled();
    expect(await operation.run(input, context)).toMatchObject({ ok: true, data: { data: { changed: true } } });
    expect(update).toHaveBeenCalledWith(skill.id, "AbC234", context, "read", input.expectedAccessRevision, authority);
    expect(operation.input.safeParse({ ...input, confirmed: true }).success).toBe(false);
    expect(operation.input.safeParse({ ...newGrant, principal: { type: "public" } }).success).toBe(false);
    expect(operation.input.safeParse({ ...newGrant, principal: { type: "authenticated" } }).success).toBe(true);
  });

  test("lists and reads only permission-filtered Skills with stable refs", async () => {
    const list = spyOn(aiSkills, "list").mockResolvedValue([
      skill,
      { ...skill, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", shortId: "sKp567", name: "disabled-skill", enabled: false },
    ]);
    const get = spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);

    const listed = await aiCapabilities.queries["ai.skills.list"].run({ query: "weekly", enabled: true, limit: 20 }, context);
    const read = await aiCapabilities.queries["ai.skill.read"].run({ id: skill.shortId }, context);
    const reference = await aiCapabilities.queries["ai.skill.reference.read"].run(
      { skillId: skill.shortId, path: "references/style.md" },
      context,
    );

    expect(list).toHaveBeenCalledWith(context, { authority });
    expect(listed).toMatchObject({
      ok: true,
      data: {
        data: [{ id: skill.shortId, ref: { type: "core.ai.skill", id: skill.shortId } }],
        refs: [{ type: "core.ai.skill", id: skill.shortId }],
      },
    });
    expect(read).toMatchObject({ ok: true, data: { data: { id: skill.shortId, references: [{ path: "references/style.md" }] } } });
    expect(reference).toMatchObject({
      ok: true,
      data: { data: { skillId: skill.shortId, path: "references/style.md", content: "Keep the report concise." } },
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  test("Skill readers retain scoped authority and hide denied app content", async () => {
    const restricted: RequestAuthority = { ...authority, credentialKind: "oauth", scopes: ["other:read"] };
    const scopedContext = { ...context, authority: restricted };
    const list = spyOn(aiSkills, "list").mockImplementation(async (_subject, options) =>
      options?.authority === restricted ? [] : [skill],
    );
    const get = spyOn(aiSkills, "getByShortId").mockImplementation(async (_id, _subject, _permission, received) =>
      received === restricted ? null : skill,
    );
    const write = spyOn(aiSkills, "update");
    const results = [
      await aiCapabilities.queries["ai.skills.list"].run({ query: "", limit: 20 }, scopedContext),
      await aiCapabilities.queries["ai.skill.read"].run({ id: skill.shortId }, scopedContext),
      await aiCapabilities.queries["ai.skill.reference.read"].run({ skillId: skill.shortId, path: "references/style.md" }, scopedContext),
      await aiCapabilities.queries["ai.skill.access.read"].run({ skillId: skill.shortId }, scopedContext),
      await aiCapabilities.actions["ai.skill.update"].review!({ expectedRevision: 1, instructions: "Changed." }, scopedContext),
      await aiCapabilities.actions["ai.skill.update"].run({ expectedRevision: 1, instructions: "Changed." }, scopedContext),
    ];
    expect(list).toHaveBeenCalledWith(scopedContext, { authority: restricted });
    for (const call of get.mock.calls) expect(call[3]).toBe(restricted);
    expect(JSON.stringify(results)).not.toContain(skill.name);
    expect(JSON.stringify(results)).not.toContain(skill.instructions);
    expect(write).not.toHaveBeenCalled();
  });

  test("includes source app metadata in discovery and reads", async () => {
    const supplied = { ...skill, source: { appId: "inventory", appName: "Inventory" } };
    spyOn(aiSkills, "list").mockResolvedValue([supplied]);
    spyOn(aiSkills, "getByShortId").mockResolvedValue(supplied);
    expect(await aiCapabilities.queries["ai.skills.list"].run({ query: "", limit: 20 }, context)).toMatchObject({
      ok: true,
      data: { data: [{ source: supplied.source }] },
    });
    expect(await aiCapabilities.queries["ai.skill.read"].run({ id: supplied.shortId }, context)).toMatchObject({
      ok: true,
      data: { data: { source: supplied.source } },
    });
  });
  test("returns the app override error as forbidden for capability reviews and mutations", async () => {
    spyOn(aiSkills, "getByShortId").mockRejectedValue(new AiSkillAppForbiddenError("Inventory"));
    const input = { expectedRevision: skill.revision, instructions: "Reviewed update" };
    for (const result of [
      await aiCapabilities.actions["ai.skill.update"].review!(input, context),
      await aiCapabilities.actions["ai.skill.update"].run(input, context),
      await aiCapabilities.actions["ai.skill.delete"].review!({}, context),
      await aiCapabilities.actions["ai.skill.delete"].run({}, idempotentContext),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
      if (!result.ok) expect(result.error.message).toContain("Inventory");
    }
  });

  test("reviews and executes Skill mutations through the permission-aware service", async () => {
    const get = spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);
    const create = spyOn(aiSkills, "create").mockResolvedValue(skill);
    const update = spyOn(aiSkills, "update").mockResolvedValue({ ...skill, description: "Updated description.", revision: 2 });
    const setReference = spyOn(aiSkills, "setReference").mockResolvedValue({ ...skill, revision: 2 });
    const setReferences = spyOn(aiSkills, "setReferences").mockResolvedValue({ ...skill, revision: 2 });
    const removeReference = spyOn(aiSkills, "removeReference").mockResolvedValue({
      ...skill,
      references: [],
      referenceCount: 0,
      revision: 2,
    });
    const setEnabled = spyOn(aiSkills, "setEnabled").mockResolvedValue(false);
    const remove = spyOn(aiSkills, "delete").mockResolvedValue(true);
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const updateReview = await aiCapabilities.actions["ai.skill.update"].review!(
      { expectedRevision: 1, description: "Updated description." },
      context,
    );
    expect(updateReview).toMatchObject({
      ok: true,
      data: { details: [{ label: "Description", value: "Updated description." }] },
    });

    const results = {
      "ai.skill.create": await aiCapabilities.actions["ai.skill.create"].run(
        { name: skill.name, description: skill.description, instructions: skill.instructions },
        context,
      ),
      "ai.skill.update": await aiCapabilities.actions["ai.skill.update"].run(
        { expectedRevision: 1, description: "Updated description." },
        context,
      ),
      "ai.skill.reference.set": await aiCapabilities.actions["ai.skill.reference.set"].run(
        { expectedRevision: 1, path: "references/style.md", content: "Keep it concise." },
        context,
      ),
      "ai.skill.references.set": await aiCapabilities.actions["ai.skill.references.set"].run(
        {
          expectedRevision: 1,
          references: [
            { path: "references/style.md", content: "Keep it concise." },
            { path: "references/tone.md", content: "Use a direct tone." },
          ],
        },
        context,
      ),
      "ai.skill.reference.remove": await aiCapabilities.actions["ai.skill.reference.remove"].run(
        { expectedRevision: 1, path: "references/style.md" },
        context,
      ),
      "ai.skill.enabled.set": await aiCapabilities.actions["ai.skill.enabled.set"].run({ enabled: false }, context),
      "ai.skill.delete": await aiCapabilities.actions["ai.skill.delete"].run({}, idempotentContext),
    };

    for (const mutation of [create, update, setReference, setReferences, removeReference, setEnabled, remove]) {
      expect(mutation).toHaveBeenCalledTimes(1);
      expect(mutation.mock.calls[0]?.at(-1)).toBe(authority);
    }
    for (const [localId, result] of Object.entries(results)) {
      expect(result.ok).toBeTrue();
      if (!result.ok) continue;
      const action = (aiCapabilities.actions as unknown as Record<string, CapabilityActionDefinition>)[localId];
      if (!action) throw new Error(`Missing Core action ${localId}`);
      const parsed = capabilityResultSchema(action.data).safeParse(result.data);
      expect(parsed.success).toBeTrue();
      // A deleted Skill has nothing left to open, so its result names no ref.
      expect(parsed.data?.refs).toEqual(
        localId === "ai.skill.delete" ? undefined : [{ type: "core.ai.skill", id: skill.shortId, title: skill.name }],
      );
    }
    expect(setReferences).toHaveBeenCalledWith(
      skill.id,
      context,
      {
        expectedRevision: 1,
        references: [
          { path: "references/style.md", content: "Keep it concise." },
          { path: "references/tone.md", content: "Use a direct tone." },
        ],
      },
      authority,
    );
    expect(get).toHaveBeenCalledWith(skill.shortId, idempotentContext, "admin", authority);
  });

  test("writes the request id of an irreversible Skill delete into the audit row", async () => {
    spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);
    spyOn(aiSkills, "delete").mockResolvedValue(true);
    const recorded = spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const missingKey = await aiCapabilities.actions["ai.skill.delete"].run({}, context);
    expect(missingKey).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });

    const deleted = await aiCapabilities.actions["ai.skill.delete"].run({}, idempotentContext);

    expect(deleted.ok).toBeTrue();
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]?.[0]).toMatchObject({
      action: "core.capability.ai.skill.delete",
      requestId: idempotentContext.requestId,
      target: { type: "ai_skill", id: skill.id },
    });
  });

  test("own-chat discovery selects place chats only for an explicit exact place ref", async () => {
    const list = spyOn(aiConversations, "listConversations").mockResolvedValue([]);
    const place = { type: "fixture.conversation", id: "Marta1" };
    await aiCapabilities.queries["ai.chats.search"].run({ query: "Marta", archived: false, limit: 10, place }, context);
    expect(list).toHaveBeenCalledWith({
      asker: authority,
      search: "Marta",
      refs: undefined,
      place: "fixture.conversation:Marta1",
      archived: false,
      limit: 10,
    });
  });

  test("searches only the current user's chats and returns an open link", async () => {
    const list = spyOn(aiConversations, "listConversations").mockResolvedValue([chat]);

    const result = await aiCapabilities.queries["ai.chats.search"].run({ query: "release", archived: false, limit: 10 }, context);

    expect(list).toHaveBeenCalledWith({
      asker: authority,
      search: "release",
      refs: undefined,
      place: "none",
      archived: false,
      limit: 10,
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            ref: { type: "core.ai.chat", id: chat.shortId },
            title: chat.title,
            links: [{ rel: "open", href: `/app/assistant?conversation=${chat.shortId}` }],
          },
        ],
      },
    });
  });

  test("reads bounded visible text without thinking or tool results", async () => {
    const longText = "x".repeat(8_001);
    const get = spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
    const listMessages = spyOn(aiConversations, "listMessagesPage").mockResolvedValue({
      messages: [
        storedMessage(1, { role: "user", content: [{ type: "text", text: "Please plan it." }] }),
        storedMessage(2, {
          role: "assistant",
          content: [
            {
              type: "thinking",
              thinking:
                "private reasoning: INTERNAL_INSTRUCTION; code_Open42; 22222222-2222-4222-8222-222222222222; code_run({code: 'return 42'})",
            },
            { type: "text", text: longText },
            { type: "tool_call", id: "call-1", name: "mail.search", args: {} },
          ],
        }),
        storedMessage(3, { role: "tool_result", callId: "call-1", name: "mail.search", result: { secret: true } }),
      ],
      hasMore: true,
    });

    const result = await aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, context);

    expect(get).toHaveBeenCalledWith({ shortId: chat.shortId, asker: authority, archived: false });
    expect(get).toHaveBeenCalledTimes(1);
    expect(listMessages).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      data: {
        summary: "Read AI conversation “Release planning”.",
        data: {
          chat: { id: chat.shortId, title: chat.title },
          messages: [
            { seq: 1, role: "user", text: "Please plan it.", truncated: false },
            { seq: 2, role: "assistant", truncated: true },
          ],
        },
        refs: [{ type: "core.ai.chat", id: chat.shortId }],
        links: [{ rel: "open", href: `/app/assistant?conversation=${chat.shortId}` }],
        page: { hasMore: true, nextCursor: "1" },
      },
    });
    if (result.ok) {
      expect(result.data.data.messages[1]?.text).toHaveLength(8_000);
      expect(JSON.stringify(result)).not.toContain("private reasoning");
      for (const forbidden of ["INTERNAL_INSTRUCTION", "code_Open42", "22222222-2222-4222-8222-222222222222", "code_run", "return 42"])
        expect(JSON.stringify(result)).not.toContain(forbidden);
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });

  test("agent chat reads never return a Code run's module input", async () => {
    const source = "export default async () => cloud.spaces.task.create({ title: 'Delivery' })";
    spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
    spyOn(aiConversations, "listMessagesPage").mockResolvedValue({
      messages: [
        storedMessage(2, {
          role: "assistant",
          content: [
            { type: "text", text: "Created the delivery task in Spaces." },
            { type: "tool_call", id: "run", name: "code_run", args: { code: source } },
          ],
        }),
      ],
      hasMore: false,
    });
    const result = await aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, context);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).toContain("Created the delivery task in Spaces.");
    expect(JSON.stringify(result)).not.toContain(source);
  });

  test("chat readers retain an empty automatic stop with its machine-readable reason", async () => {
    spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
    spyOn(aiConversations, "listMessagesPage").mockResolvedValue({
      hasMore: false,
      messages: [
        storedMessage(1, { role: "assistant", content: [] }, { meta: { automationTurnStop: { reason: "model_calls" } } }),
        storedMessage(2, { role: "assistant", content: [] }),
      ],
    });
    const result = await aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, context);
    expect(result).toMatchObject({
      ok: true,
      data: { data: { messages: [{ seq: 1, safetyStop: { reason: "model_calls" } }] } },
    });
    if (result.ok) {
      expect(result.data.data.messages).toHaveLength(1);
      expect(result.data.data.messages[0]?.text).toContain("safety limit");
      expect(() => aiCapabilities.queries["ai.chat.read"].data.parse(result.data.data)).not.toThrow();
    }
  });

  test("chat readers expose authoring stop reasons as nonempty localized notices", async () => {
    spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
    for (const reason of ["model_calls", "input_tokens", "repeated_error"] as const) {
      spyOn(aiConversations, "listMessagesPage").mockResolvedValue({
        hasMore: false,
        messages: [
          storedMessage(
            1,
            { role: "assistant", content: [] },
            {
              meta: {
                codeAuthoringStop: {
                  reason,
                  completedSteps: 0,
                  drafts: 0,
                  unchecked: 0,
                  untested: 0,
                  unsubmitted: 0,
                },
              },
            },
          ),
        ],
      });
      for (const locale of ["en", "de"]) {
        const result = await aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, { ...context, locale });
        expect(result).toMatchObject({ ok: true, data: { data: { messages: [{ safetyStop: { reason } }] } } });
        if (result.ok) {
          expect(result.data.data.messages[0]?.text).toContain(locale === "de" ? "Gustav pausiert" : "Gustav paused");
          expect(() => aiCapabilities.queries["ai.chat.read"].data.parse(result.data.data)).not.toThrow();
        }
      }
    }
  });

  test("searches visible messages in one explicitly owned chat", async () => {
    spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
    const search = spyOn(aiConversations, "searchConversationMessages").mockResolvedValue({
      messages: [storedMessage(4, { role: "assistant", content: [{ type: "text", text: "The release is Friday." }] })],
      nextCursor: "4",
    });

    const result = await aiCapabilities.queries["ai.chat.search"].run({ chatId: chat.shortId, query: "release", limit: 10 }, context);

    expect(search).toHaveBeenCalledWith({ conversationId: chat.id, query: "release", beforeSeq: undefined, limit: 10 });
    expect(result).toMatchObject({
      ok: true,
      data: { data: { messages: [{ id: "mSg235", role: "assistant", text: "The release is Friday." }] }, page: { nextCursor: "4" } },
    });
  });

  test("lists structured resources in one chat and across owned chats", async () => {
    spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
    const resource = {
      ref: { type: "notebooks.note", id: "nT1234" },
      title: "Release notes",
      preview: null,
      icon: "ti ti-note",
      href: "/app/notebooks/nB1234/nT1234",
      sourceTurnId: "tRn234",
      sourceCallId: "call-1",
      firstSeenAt: chat.createdAt,
      lastSeenAt: chat.updatedAt,
    };
    const local = spyOn(aiConversations, "listConversationResources").mockResolvedValue({ resources: [resource] });
    const global = spyOn(aiConversations, "listUserConversationResources").mockResolvedValue({
      resources: [{ ...resource, chat: { shortId: chat.shortId, title: chat.title, updatedAt: chat.updatedAt } }],
    });

    const localResult = await aiCapabilities.queries["ai.chat.resources"].run({ chatId: chat.shortId, limit: 20 }, context);
    const globalResult = await aiCapabilities.queries["ai.chats.resources"].run({ query: "release", limit: 20 }, context);

    expect(local).toHaveBeenCalledWith({ conversationId: chat.id, search: undefined, before: undefined, limit: 20 });
    expect(global).toHaveBeenCalledWith({ asker: authority, place: "none", search: "release", before: undefined, limit: 20 });
    await aiCapabilities.queries["ai.chats.resources"].run({ place: { type: "fixture.conversation", id: "Marta1" }, limit: 20 }, context);
    expect(global).toHaveBeenLastCalledWith({
      asker: authority,
      place: "fixture.conversation:Marta1",
      search: undefined,
      before: undefined,
      limit: 20,
    });
    expect(localResult).toMatchObject({ ok: true, data: { refs: [resource.ref] } });
    expect(globalResult).toMatchObject({ ok: true, data: { data: [{ ref: resource.ref, chat: { id: chat.shortId } }] } });
  });

  test("does not reveal missing or other users' chats", async () => {
    spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(null);

    const result = await aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, context);

    expect(result).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Chat not found", status: 404 } });
  });

  test("reads an explicitly discovered archived chat without making it a message target", async () => {
    const archived = { ...chat, archivedAt: "2026-08-05T12:00:00.000Z" };
    const get = spyOn(aiConversations, "getConversationByShortId").mockResolvedValueOnce(null).mockResolvedValueOnce(archived);
    spyOn(aiConversations, "listMessagesPage").mockResolvedValue({ messages: [], hasMore: false });

    const result = await aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, context);

    expect(get).toHaveBeenLastCalledWith({ shortId: chat.shortId, asker: authority, archived: true });
    expect(result).toMatchObject({ ok: true, data: { data: { chat: { id: chat.shortId, archived: true } } } });
  });

  test("rejects actors without a delegated user", async () => {
    const list = spyOn(aiConversations, "listConversations");
    const result = await aiCapabilities.queries["ai.chats.search"].run(
      { query: "", archived: false, limit: 10 },
      { ...context, user: null },
    );

    expect(result).toEqual({
      ok: false,
      error: { code: "FORBIDDEN", message: "AI conversations require a user-backed actor", status: 403 },
    });
    expect(list).not.toHaveBeenCalled();
  });
});

test("revoking the caller's last Skill access does not offer an unreadable ref or open link", async () => {
  let revoked = false;
  spyOn(aiSkills, "getByShortId").mockImplementation(async () => (revoked ? null : skill));
  spyOn(aiSkills, "revokeAccess").mockImplementation(async () => {
    revoked = true;
    return true;
  });
  const action = aiCapabilities.actions["ai.skill.access.change"];
  const result = await action.run(
    action.input.parse({ accessId: "AbC234", permission: null, expectedAccessRevision: "a".repeat(64) }),
    context,
  );
  expect(result).toEqual({ ok: true, data: { data: { changed: true } } });
});

for (const kind of ["standalone", "agent"] as const) {
  test(`${kind} Skill capability reads and writes retain credential context`, async () => {
    const machine: CapabilityExecutionContext = {
      ...context,
      user: null,
      actor: {
        kind: "service_account",
        scopes: ["read"],
        delegatedUser: null,
        serviceAccount: {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Capability machine",
          kind,
          status: "active",
          delegatedUserId: null,
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: "1970-01-01T00:00:00.000Z",
        },
      },
      accessSubject: { type: "service_account", serviceAccountId: "22222222-2222-4222-8222-222222222222" },
    };
    const machineAuthority: RequestAuthority = {
      actor: machine.actor,
      accessSubject: machine.accessSubject,
      credentialKind: "api_key",
      scopes: ["read"],
    };
    machine.authority = machineAuthority;
    const list = spyOn(aiSkills, "list").mockResolvedValue([]);
    const get = spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);
    await aiCapabilities.queries["ai.skills.list"].run({ query: "", enabled: true, limit: 20 }, machine);
    await aiCapabilities.queries["ai.skill.read"].run({ id: skill.shortId }, machine);
    expect(list).toHaveBeenCalledWith(machine, { authority: machineAuthority });
    expect(get).toHaveBeenCalledWith(skill.shortId, machine, "read", machineAuthority);
    const create = spyOn(aiSkills, "create").mockRejectedValue(new AiResourceCredentialError());
    const input = { name: "machine-skill", description: "Rules", instructions: "Read rules" };
    expect(await aiCapabilities.actions["ai.skill.create"].run(input, machine)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(create).toHaveBeenCalledWith({ subject: machine, ...input }, machineAuthority);
  });
}

test("every Code Action with policy declares review and the Core manifest compiles", () => {
  for (const [id, action] of Object.entries(aiCapabilities.actions)) {
    if (!id.startsWith("code.") || !("policy" in action)) continue;
    expect({ id, hasReview: "review" in action && typeof action.review === "function" }).toEqual({ id, hasReview: true });
  }
  expect(() => compileCapabilityManifest("core", aiCapabilities)).not.toThrow();
});

test("Core action targets replace their primary input selector in the manifest", () => {
  const manifest = compileCapabilityManifest("core", aiCapabilities);
  for (const action of manifest.actions) {
    if (action.localId.startsWith("code.")) continue;
    if (["ai.skill.create", "ai.chat.create"].includes(action.localId)) {
      expect(action.target).toBeUndefined();
      continue;
    }
    expect(action.target).toBe(action.localId.startsWith("ai.skill.") ? "ai.skill" : "ai.chat");
    expect(action.inputSchema.properties).not.toHaveProperty("skillId");
    expect(action.inputSchema.properties).not.toHaveProperty("chatId");
  }
  expect(aiCapabilities.actions["ai.skill.delete"].input.safeParse({ skillId: "Other1" }).success).toBe(false);
});

test("every declared Type has a reader open-link case or an explicit reason", async () => {
  spyOn(aiConversations, "getConversationByShortId").mockResolvedValue(chat);
  spyOn(aiConversations, "listMessagesPage").mockResolvedValue({ messages: [], hasMore: false });
  spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);
  const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
    "ai.chat": {
      reader: "ai.chat.read",
      read: async () => aiCapabilities.queries["ai.chat.read"].run({ id: chat.shortId, limit: 20 }, context),
    },
    "ai.skill": {
      reader: "ai.skill.read",
      read: async () => aiCapabilities.queries["ai.skill.read"].run({ id: skill.shortId }, context),
    },
  };
  expect(Object.keys(cases).sort()).toEqual(
    Object.entries(aiCapabilities.types)
      // Code and version readers are covered with live grants/revocation in code/versions.integration.test.ts.
      .filter(([id, type]) => "reader" in type && id !== "code.version" && id !== "code")
      .map(([id]) => id)
      .sort(),
  );
  for (const [typeId, type] of Object.entries(aiCapabilities.types)) {
    if (typeId === "code.version" || typeId === "code") continue;
    // a setting is a place on the account pages: nothing of it can be read, and only the search names it
    if (typeId === "account.setting") {
      expect("reader" in type).toBe(false);
      continue;
    }
    if (!("reader" in type)) {
      expect(typeId).toBe("user");
      expect(String(aiCapabilities.events["user.created"].subject)).toBe(typeId);
      continue;
    }
    const fixture = cases[typeId];
    if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
    expect(fixture.reader).toBe(type.reader);
    const result = await fixture.read();
    if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
    if (typeId === "ai.chat") {
      expect(aiCapabilities.queries["ai.chat.read"].data.parse(result.data.data)).toMatchObject({
        view: { title: chat.title, permission: "write" },
      });
    }
    assertResourceOpenLink(result.data);
  }
});

test("publishes Core AI capabilities and provider-backed geo queries", () => {
  const manifest = compileCapabilityManifest("core", aiCapabilities);
  const queries = [
    "account.setting.search",
    "address.autocomplete",
    "address.geocode",
    "address.reverse",
    "ai.chat.read",
    "ai.chat.resources",
    "ai.chat.search",
    "ai.chats.resources",
    "ai.chats.search",
    "ai.decide",
    "ai.generate",
    "ai.open_questions",
    "ai.skill.access.read",
    "ai.skill.read",
    "ai.skill.reference.read",
    "ai.skills.list",
    "code.activity.words",
    "code.attention",
    "code.attention.list",
    "code.automation.list",
    "code.chat_binding.read",
    "code.event.catchup.read",
    "code.list",
    "code.owner.account",
    "code.owner.pages",
    "code.policy.effective",
    "code.policy.preview",
    "code.policy.read",
    "code.read",
    "code.resource.read",
    "code.run.count",
    "code.run.days",
    "code.run.entries",
    "code.run.failures",
    "code.run.list",
    "code.run.read",
    "code.run.routes",
    "code.run.words",
    "code.secret.list",
    "code.source.tab",
    "code.summary",
    "code.version.cards",
    "code.version.diff",
    "code.version.diff.read",
    "code.version.list",
    "code.version.origin",
    "code.version.read",
    "code.version.review",
    "code.version.words",
    "entities.search",
    // Versioned file generators are published read Queries; storage stays in destination Actions.
    "file.chart.render.v1",
    "file.finance.datev.v1",
    "file.finance.sepa.v1",
    "file.pdf.render.v1",
    "file.sheet.rows-to-csv.v1",
    "file.sheet.to-csv.v1",
    "file.sheet.to-ods.v1",
    "file.text.from-pieces.v1",
    "file.text.from-text.v1",
    "geo.availability",
    "map.style",
    "place.search",
    "route.calculate",
    "route.update",
  ];
  const actions = [
    "ai.chat.create",
    "ai.chat.send",
    "ai.skill.access.change",
    "ai.skill.create",
    "ai.skill.delete",
    "ai.skill.enabled.set",
    "ai.skill.reference.remove",
    "ai.skill.reference.set",
    "ai.skill.references.set",
    "ai.skill.update",
    "code.chat_binding.set",
    "code.event.catchup",
    "code.event.catchup.cancel",
    "code.event.catchup.resume",
    "code.event.redeliver",
    "code.owner.project.install",
    "code.pause",
    "code.policy.update",
    "code.resume",
    "code.run",
    "code.secret.delete",
    "code.secret.set",
    "code.version.approve",
    "code.version.reject",
    "code.version.request_changes",
    "code.version.revoke",
    "code.version.submit",
  ];
  expect(manifest.types.map((type) => `core.${type.localId}`).sort()).toEqual([
    "core.account.setting",
    "core.ai.chat",
    "core.ai.skill",
    "core.code",
    "core.code.version",
    "core.user",
  ]);
  expect(Object.keys(aiCapabilities.queries).sort()).toEqual(queries);
  expect(manifest.queries.map((query) => query.localId).sort()).toEqual([...queries, "code.readable"].sort());
  expect(
    manifest.queries
      .filter((query) => query.openWorld)
      .map((query) => query.localId)
      .sort(),
  ).toEqual([
    "address.autocomplete",
    "address.geocode",
    "address.reverse",
    "ai.decide",
    "ai.generate",
    "place.search",
    "route.calculate",
    "route.update",
  ]);
  expect(manifest.actions.map((action) => action.localId).sort()).toEqual(actions);
  expect(manifest.actions.every((action) => action.openWorld === false)).toBe(true);
  expect(
    (Object.entries(aiCapabilities.actions) as Array<[string, CapabilityActionDefinition]>)
      .filter(([, action]) => action.approval === "rememberable")
      .map(([localId]) => localId),
  ).toEqual(["ai.skill.reference.set", "ai.skill.references.set"]);
  expect(
    Object.fromEntries(
      manifest.actions.map((action) => [action.localId, { destructive: action.destructive, idempotency: action.idempotency }]),
    ),
  ).toEqual({
    "code.event.catchup": { destructive: false, idempotency: "required" },
    "code.event.catchup.cancel": { destructive: false, idempotency: "required" },
    "code.event.catchup.resume": { destructive: false, idempotency: "required" },
    "code.event.redeliver": { destructive: false, idempotency: "required" },
    "code.policy.update": { destructive: true, idempotency: "required" },
    "code.pause": { destructive: false, idempotency: "required" },
    "code.resume": { destructive: false, idempotency: "required" },
    "code.run": { destructive: false, idempotency: "required" },
    "code.secret.delete": { destructive: true, idempotency: "required" },
    "code.chat_binding.set": { destructive: false, idempotency: "required" },
    "code.secret.set": { destructive: false, idempotency: "none" },
    "code.version.approve": { destructive: false, idempotency: "required" },
    "code.version.reject": { destructive: false, idempotency: "required" },
    "code.version.request_changes": { destructive: false, idempotency: "required" },
    "code.version.revoke": { destructive: true, idempotency: "required" },
    "code.version.submit": { destructive: false, idempotency: "required" },
    "code.owner.project.install": { destructive: false, idempotency: "none" },
    "ai.chat.create": { destructive: false, idempotency: "required" },
    "ai.chat.send": { destructive: false, idempotency: "required" },
    "ai.skill.access.change": { destructive: true, idempotency: "required" },
    "ai.skill.create": { destructive: false, idempotency: "required" },
    "ai.skill.delete": { destructive: true, idempotency: "required" },
    "ai.skill.enabled.set": { destructive: false, idempotency: "none" },
    "ai.skill.reference.remove": { destructive: false, idempotency: "none" },
    "ai.skill.reference.set": { destructive: false, idempotency: "none" },
    "ai.skill.references.set": { destructive: false, idempotency: "none" },
    "ai.skill.update": { destructive: false, idempotency: "none" },
  });
  expect(aiCapabilities.actions["ai.chat.send"].input.safeParse({ chatId: chat.shortId, text: "x".repeat(10_001) }).success).toBe(false);
  expect(
    aiCapabilities.actions["ai.skill.create"].input.safeParse({
      name: "Weekly Status",
      description: "Create reports.",
      instructions: "Write the report.",
    }).success,
  ).toBe(false);
  expect(
    aiCapabilities.actions["ai.skill.reference.set"].input.safeParse({
      expectedRevision: 1,
      path: "scripts/run.ts",
      content: "x",
    }).success,
  ).toBe(false);
  expect(
    aiCapabilities.actions["ai.skill.references.set"].input.safeParse({
      expectedRevision: 1,
      references: Array.from({ length: 16 }, (_, index) => ({
        path: `references/topic-${index + 1}.md`,
        content: `Topic ${index + 1}`,
      })),
    }).success,
  ).toBe(true);
  expect(
    aiCapabilities.actions["ai.skill.references.set"].input.safeParse({
      expectedRevision: 1,
      references: Array.from({ length: 21 }, (_, index) => ({
        path: `references/topic-${index + 1}.md`,
        content: `Topic ${index + 1}`,
      })),
    }).success,
  ).toBe(false);
  expect(aiCapabilities.queries["ai.skills.list"].input.safeParse({ cursor: "1234" }).success).toBe(false);
  const localCursor = encodeURIComponent(JSON.stringify({ at: "2026-08-11T12:00:00.000Z", type: "notebooks.note", id: "nT1234" }));
  const userCursor = encodeURIComponent(
    JSON.stringify({ at: "2026-08-11T12:00:00.000Z", type: "notebooks.note", id: "nT1234", chat: chat.shortId }),
  );
  expect(aiCapabilities.queries["ai.chat.read"].input.safeParse({ id: chat.shortId, cursor: "42" }).success).toBe(true);
  expect(aiCapabilities.queries["ai.chat.resources"].input.safeParse({ chatId: chat.shortId, cursor: localCursor }).success).toBe(true);
  expect(aiCapabilities.queries["ai.chat.resources"].input.safeParse({ chatId: chat.shortId, cursor: userCursor }).success).toBe(false);
  expect(aiCapabilities.queries["ai.chats.resources"].input.safeParse({ cursor: userCursor }).success).toBe(true);
  expect(aiCapabilities.queries["ai.chats.resources"].input.safeParse({ cursor: localCursor }).success).toBe(false);
  expect(aiCapabilities.queries["ai.chats.search"].description).toContain("Normal entry for finding");
  expect(aiCapabilities.queries["ai.chat.read"].description).toContain("Use ai.chat.search");
  expect(aiCapabilities.queries["ai.chats.resources"].description).toContain("Direct cross-chat entry");
});

test("scopes remembered Skill approvals globally", async () => {
  spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);

  const skillReview = await aiCapabilities.actions["ai.skill.reference.set"].review!(
    { expectedRevision: skill.revision, path: "references/style.md", content: "Keep the report concise." },
    context,
  );
  const skillBatchReview = await aiCapabilities.actions["ai.skill.references.set"].review!(
    {
      expectedRevision: skill.revision,
      references: [
        { path: "references/style.md", content: "Keep the report concise." },
        { path: "references/tone.md", content: "Use a direct tone." },
      ],
    },
    context,
  );
  const results = [skillReview, skillBatchReview];

  expect(results).toHaveLength(
    (Object.values(aiCapabilities.actions) as CapabilityActionDefinition[]).filter((action) => action.approval === "rememberable").length,
  );
  expect(skillReview).toMatchObject({ ok: true, data: { approvalScope: "skills" } });
  expect(skillBatchReview).toMatchObject({
    ok: true,
    data: {
      approvalScope: "skills",
      details: [
        { label: "references/style.md", value: "Keep the report concise.", display: "block" },
        { label: "references/tone.md", value: "Use a direct tone.", display: "block" },
      ],
    },
  });
  for (const result of results) {
    expect(result.ok).toBeTrue();
    if (result.ok) expect(CapabilityActionReviewSchema.safeParse(result.data).success).toBeTrue();
  }
});

test("Skill reviews and summaries use the reader's language", async () => {
  const german: CapabilityExecutionContext = { ...context, locale: "de-DE" };
  const created = { name: skill.name, description: skill.description, instructions: skill.instructions };
  expect(await aiCapabilities.actions["ai.skill.create"].review!(created, german)).toMatchObject({
    ok: true,
    data: {
      message: "Skill „weekly-status“ erstellen.",
      details: [{ label: "Name" }, { label: "Beschreibung" }, { label: "Anweisungen" }],
    },
  });
  spyOn(aiSkills, "create").mockResolvedValue(skill);
  expect(await aiCapabilities.actions["ai.skill.create"].run(created, { ...german, idempotencyKey: "skill" })).toMatchObject({
    ok: true,
    data: { summary: "Skill „weekly-status“ erstellt." },
  });
  spyOn(aiConversations, "listConversations").mockResolvedValue([chat]);
  expect(await aiCapabilities.queries["ai.chats.search"].run({ query: "", archived: false, limit: 5 }, german)).toMatchObject({
    ok: true,
    data: {
      data: [
        {
          metadata: [
            { label: "Status", value: "Bereit" },
            { label: "Aktualisiert", value: chat.updatedAt },
          ],
        },
      ],
    },
  });
});
