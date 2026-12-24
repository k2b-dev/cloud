import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAccess } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { app } from "../config";
import { resolveConversation } from "../conversation-entry";
import { chatService } from "../service";
import { type ConversationContext, conversationPermissions, readConversation } from "../service/access";
import { openParticipant } from "../service/read-state";
import * as resources from "../service/resource-access";
import { messageFixtures } from "./messages.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
suite("conversation permission contexts", () => {
  const f = messageFixtures();
  const calls = {
    read: (context: ConversationContext) => readConversation({ ...context, required: "read" }),
    conversation: (context: ConversationContext) => chatService.conversations.get(context),
    update: (context: ConversationContext) => chatService.conversations.update({ ...context, input: { name: "Changed" } }),
    members: (context: ConversationContext) => chatService.conversations.members.list(context),
    memberPreview: (context: ConversationContext) => chatService.conversations.members.preview({ ...context, input: { members: [] } }),
    memberAdd: (context: ConversationContext) => chatService.conversations.members.add({ ...context, input: { members: [] } }),
    memberUpdate: (context: ConversationContext) =>
      chatService.conversations.members.update({
        ...context,
        accessId: "00000000-0000-4000-8000-000000000001",
        input: { permission: "read" },
      }),
    memberRemove: (context: ConversationContext) =>
      chatService.conversations.members.remove({ ...context, accessId: "00000000-0000-4000-8000-000000000001" }),
    leave: (context: ConversationContext) => chatService.conversations.leave({ ...context, input: {} }),
    leaveSuccessor: (context: ConversationContext) =>
      chatService.conversations.leave({ ...context, input: { successor: "00000000-0000-4000-8000-000000000001" } }),
    discoveryPreview: (context: ConversationContext) => chatService.channels.preview({ ...context, input: [] }),
    discoveryRead: (context: ConversationContext) => chatService.channels.get(context),
    discoveryWrite: (context: ConversationContext) => chatService.channels.update({ ...context, input: { entries: [] } }),
    join: (context: ConversationContext) => chatService.channels.join(context),
    preferencesRead: (context: ConversationContext) => chatService.notificationPreferences.get(context),
    preferencesWrite: (context: ConversationContext) =>
      chatService.notificationPreferences.set({ ...context, input: { level: "default" } }),
    personal: (context: ConversationContext) => chatService.personal.update({ ...context, input: { archived: true } }),
    readState: (context: ConversationContext) => chatService.readState.read({ ...context, input: { seq: 0 } }),
    unread: (context: ConversationContext) => chatService.readState.markUnread({ ...context, input: {} }),
    participant: (context: ConversationContext) => openParticipant(context),
    send: (context: ConversationContext) => chatService.messages.send({ ...context, input: { clientId: "denied-send", body: "Hello" } }),
    history: (context: ConversationContext) => chatService.messages.list(context),
    snapshot: (context: ConversationContext) => chatService.messages.snapshot(context),
    message: (context: ConversationContext) => chatService.messages.get({ ...context, messageId: "Msg001" }),
    changes: (context: ConversationContext) => chatService.messages.changes({ ...context, query: { afterRev: 0 } }),
    edit: (context: ConversationContext) =>
      chatService.messages.edit({ ...context, messageId: "Msg001", input: { clientId: "denied-edit", revision: 0, body: "Changed" } }),
    delete: (context: ConversationContext) =>
      chatService.messages.delete({ ...context, messageId: "Msg001", input: { clientId: "denied-delete", revision: 0 } }),
    reactionRead: (context: ConversationContext) => chatService.reactions.list({ ...context, messageId: "Msg001" }),
    reactionWrite: (context: ConversationContext) => chatService.reactions.set({ ...context, messageId: "Msg001", emoji: "👍", on: true }),
    threads: (context: ConversationContext) => chatService.threads.list(context),
    threadCreate: (context: ConversationContext) => chatService.threads.create({ ...context, input: { name: "Thread" } }),
    threadUpdate: (context: ConversationContext) =>
      chatService.threads.update({ ...context, threadId: "Thread", input: { name: "Changed" } }),
    threadResource: (context: ConversationContext) =>
      chatService.threads.forResource({ ...context, input: { ref: { type: "spaces.space", id: "Space1" } } }),
    follow: (context: ConversationContext) => chatService.threadFollows.set({ ...context, threadId: "Thread", following: true }),
    mentions: (context: ConversationContext) => chatService.mentions.candidates(context),
    shared: (context: ConversationContext) => chatService.shared.list(context),
    events: (context: ConversationContext) => chatService.itemEvents.list({ ...context, query: {} }),
    malformedEvents: (context: ConversationContext) => chatService.itemEvents.list({ ...context, query: { limit: -1 } }),
    upload: (context: ConversationContext) =>
      chatService.attachments.upload({ ...context, filename: "file.txt", mimeType: "text/plain", content: new Uint8Array() }),
    download: (context: ConversationContext) => chatService.attachments.download({ ...context, attachmentId: "File01" }),
    discard: (context: ConversationContext) => chatService.attachments.discard({ ...context, attachmentId: "File01" }),
  };

  test("every service rejects another target and reuses the denial without SQL", async () => {
    const owner = await f.person();
    const outside = await f.person();
    const chat = await f.fixture(owner);
    const foreign = await f.fixture(outside);
    const meter = await meterSql();
    try {
      const entry = await resolveConversation({ ...owner.context, conversationId: chat.shortId });
      if (!entry.ok) throw new Error(entry.error.message);
      const context = { ...entry.data, conversationId: foreign.shortId };
      expect(
        await meter.during(async () => {
          expect((await calls.read(context)).ok).toBeFalse();
        }),
      ).toHaveLength(2);
      for (const [name, run] of Object.entries(calls)) {
        expect(
          await meter.during(async () => {
            expect((await run(context)).ok, name).toBeFalse();
          }),
          name,
        ).toEqual([]);
      }
    } finally {
      await meter.close();
    }
  });

  test("read and write grants cannot enter services requiring a higher tier", async () => {
    const owner = await f.person();
    const viewer = await f.person();
    const adminOnly = new Set([
      "memberPreview",
      "memberAdd",
      "memberUpdate",
      "memberRemove",
      "leaveSuccessor",
      "discoveryPreview",
      "discoveryRead",
      "discoveryWrite",
      "threadCreate",
      "threadUpdate",
    ]);
    const writeOnly = new Set(["update", "send", "edit", "delete", "threadResource", "upload"]);
    const meter = await meterSql();
    try {
      for (const level of ["read", "write"] as const) {
        const chat = await f.fixture(owner, [{ person: viewer, permission: level }]);
        const admission = await resolveConversation({ ...viewer.context, conversationId: chat.shortId });
        if (!admission.ok) throw new Error(admission.error.message);
        for (const [name, run] of Object.entries(calls)) {
          if (!adminOnly.has(name) && !(level === "read" && writeOnly.has(name))) continue;
          const statements = await meter.during(async () => {
            const result = await run(admission.data);
            expect(result.ok, name).toBe(false);
            if (name === "leaveSuccessor")
              expect(result).toMatchObject({
                ok: false,
                error: { code: "FORBIDDEN", status: 403, message: "You do not have permission for this action." },
              });
          });
          expect(statements, name).toEqual([]);
        }
      }
    } finally {
      await meter.close();
    }
  });

  test("local system grants cannot substitute for provider admission", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    await sql`UPDATE chat.conversations SET kind='system',resource_type='spaces.space',resource_id=${chat.shortId} WHERE id=${chat.id}::uuid`;
    const provider = spyOn(resources, "readResource").mockResolvedValue(null);
    const meter = await meterSql();
    try {
      const context = { ...owner.context, conversationId: chat.shortId, permissions: conversationPermissions(owner.context) };
      expect((await calls.read(context)).ok).toBeFalse();
      for (const [name, run] of Object.entries(calls)) {
        const statements = await meter.during(async () => {
          expect((await run(context)).ok, name).toBe(false);
        });
        expect(statements, name).toEqual([]);
      }
      provider.mockResolvedValue({ permission: "read", title: "Place", typeTitle: "Space", icon: "folder" });
      const admitted = await resolveConversation({ ...owner.context, conversationId: chat.shortId });
      if (!admitted.ok) throw new Error(admitted.error.message);
      expect(await calls.send(admitted.data)).toMatchObject({ ok: false, error: { status: 403 } });
    } finally {
      provider.mockRestore();
      await meter.close();
    }
  });

  test("system discovery is read after the owner responds", async () => {
    const owner = await f.person();
    const reader = await f.person();
    const chat = await f.fixture(owner);
    await sql`UPDATE chat.conversations SET kind='system',resource_type='spaces.space',resource_id=${chat.shortId} WHERE id=${chat.id}::uuid`;
    const grant = await createAccess({ principal: { type: "user", userId: reader.id }, permission: "write" });
    if (!grant.ok) throw new Error(grant.error.message);
    await sql`INSERT INTO chat.conversation_access (conversation_id,access_id,role,added_by_type,added_by_id) VALUES
      (${chat.id}::uuid,${grant.data.id}::uuid,'discoverable','user',${owner.id}::uuid)`;
    const provider = spyOn(resources, "readResource").mockImplementation(async () => {
      await sql`DELETE FROM chat.conversation_access WHERE access_id=${grant.data.id}::uuid`;
      return { permission: "write", title: "Place", typeTitle: "Space", icon: "folder" };
    });
    try {
      const entry = await resolveConversation({ ...reader.context, conversationId: chat.shortId });
      if (!entry.ok) throw new Error(entry.error.message);
      await sql`INSERT INTO chat.conversation_access (conversation_id,access_id,role,added_by_type,added_by_id) VALUES
      (${chat.id}::uuid,${grant.data.id}::uuid,'discoverable','user',${owner.id}::uuid)`;
      expect(await calls.join(entry.data)).toMatchObject({ ok: false, error: { status: 403 } });
    } finally {
      provider.mockRestore();
    }
  });
  test("replay and locks use the admitted target even when the caller changes its ID", async () => {
    const owner = await f.person();
    const first = await f.fixture(owner);
    const second = await f.fixture(owner);
    const entry = await resolveConversation({ ...owner.context, conversationId: first.shortId });
    if (!entry.ok) throw new Error(entry.error.message);
    const other = await resolveConversation({ ...owner.context, conversationId: second.shortId });
    if (!other.ok) throw new Error(other.error.message);
    expect((await calls.send(other.data)).ok).toBeTrue();
    const input = { ...entry.data, input: { clientId: "denied-send", body: "Hello" } };
    const sent = chatService.messages.send(input);
    input.conversationId = second.shortId;
    expect(await sent).toMatchObject({ ok: true, data: { created: true, message: { conversationId: first.shortId } } });
    await sql`DELETE FROM chat.conversation_access WHERE conversation_id=${first.id}::uuid`;
    expect(await calls.update(entry.data)).toMatchObject({ ok: false, error: { status: 404 } });
  });

  test("clearing the input ID cannot turn an admitted discovery preview into a personal operation", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const headers = await f.credential();
    const key = await serviceAccountCredentials.authenticateApiToken(headers.authorization.slice("Bearer ".length));
    if (!key) throw new Error("Missing test credential");
    const account = key.serviceAccount;
    const grant = await createAccess({ principal: { type: "service_account", serviceAccountId: account.id }, permission: "admin" });
    if (!grant.ok) throw new Error(grant.error.message);
    await sql`INSERT INTO chat.conversation_access (conversation_id,access_id,role,added_by_type,added_by_id) VALUES
      (${chat.id}::uuid,${grant.data.id}::uuid,'member','user',${owner.id}::uuid)`;
    const authority = {
      actor: { kind: "service_account" as const, serviceAccount: account, delegatedUser: null, scopes: ["admin"] },
      accessSubject: { type: "service_account" as const, serviceAccountId: account.id },
      credentialKind: "api_key" as const,
      scopes: ["admin"],
    };
    const entry = await resolveConversation({ ...authority, authority, conversationId: chat.shortId });
    if (!entry.ok) throw new Error(entry.error.message);
    const input = { ...entry.data, input: [] };
    const preview = chatService.channels.preview(input);
    input.conversationId = "";
    expect(await preview).toMatchObject({ ok: true, data: { audienceCount: 0 } });
  });

  test("a read credential cannot join a write audience or change member-only state", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const headers = await f.credential();
    const key = await serviceAccountCredentials.authenticateApiToken(headers.authorization.slice("Bearer ".length));
    if (!key) throw new Error("Missing test credential");
    const account = key.serviceAccount;
    const grant = await createAccess({ principal: { type: "service_account", serviceAccountId: account.id }, permission: "write" });
    if (!grant.ok) throw new Error(grant.error.message);
    await sql`INSERT INTO chat.conversation_access (conversation_id,access_id,role,added_by_type,added_by_id) VALUES
      (${chat.id}::uuid,${grant.data.id}::uuid,'discoverable','user',${owner.id}::uuid)`;
    const authority = {
      actor: { kind: "service_account" as const, serviceAccount: account, delegatedUser: null, scopes: ["read"] },
      accessSubject: { type: "service_account" as const, serviceAccountId: account.id },
      credentialKind: "api_key" as const,
      scopes: ["read"],
    };
    const admitted = await resolveConversation({ ...authority, authority, conversationId: chat.shortId });
    if (!admitted.ok) throw new Error(admitted.error.message);
    const meter = await meterSql();
    try {
      for (const run of [calls.personal, calls.join]) {
        expect(
          await meter.during(async () => {
            expect(await run(admitted.data)).toMatchObject({ ok: false, error: { status: 403 } });
          }),
        ).toEqual([]);
      }
    } finally {
      await meter.close();
    }
    expect(
      await sql<{ exists: number }[]>`SELECT 1 AS exists FROM chat.conversation_access ca JOIN auth.access a ON a.id=ca.access_id
      WHERE ca.conversation_id=${chat.id}::uuid AND ca.role='member' AND a.service_account_id=${account.id}::uuid`,
    ).toEqual([]);
  });

  test("ordinary and system admission have fixed budgets and no full row on denial", async () => {
    const owner = await f.person();
    const outside = await f.person();
    const ordinary = await f.fixture(owner);
    const system = await f.fixture(owner);
    await sql`UPDATE chat.conversations SET kind = 'system', resource_type = 'spaces.space', resource_id = 'Space1' WHERE id = ${system.id}::uuid`;
    await app.settings.get("chat.discoverable_authenticated");
    const ownerReader = spyOn(resources, "readResource");
    const meter = await meterSql();
    try {
      for (const entry of [
        { name: "ordinary admitted", conversationId: ordinary.shortId, context: owner.context, allowed: true, grants: 1, total: 2 },
        { name: "ordinary denied", conversationId: ordinary.shortId, context: outside.context, allowed: false, grants: 1, total: 2 },
        { name: "system admitted", conversationId: system.shortId, context: owner.context, allowed: true, grants: 2, total: 4 },
        { name: "system denied", conversationId: system.shortId, context: outside.context, allowed: false, grants: 2, total: 3 },
      ]) {
        ownerReader.mockResolvedValue(entry.allowed ? { permission: "write", title: "Place", typeTitle: "Space", icon: "folder" } : null);
        ownerReader.mockClear();
        const statements = await meter.during(async () => {
          const admission = await resolveConversation({ ...entry.context, conversationId: entry.conversationId });
          expect(admission.ok, entry.name).toBe(entry.allowed);
          if (admission.ok) expect((await readConversation({ ...admission.data, required: "read" })).ok).toBe(true);
        });
        expect(statements, entry.name).toHaveLength(entry.total);
        expect(
          statements.filter((statement) => statement.startsWith("SELECT s.position")),
          entry.name,
        ).toHaveLength(entry.grants);
        expect(
          statements.filter((statement) => statement.startsWith("SELECT * FROM chat.conversations")),
          entry.name,
        ).toHaveLength(entry.allowed ? 1 : 0);
        expect(ownerReader, entry.name).toHaveBeenCalledTimes(entry.name.startsWith("system") ? 1 : 0);
      }
    } finally {
      await meter.close();
      ownerReader.mockRestore();
    }
  });
});
