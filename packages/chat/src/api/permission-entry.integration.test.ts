import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { resolvePermissionSet } from "@k2b/cloud/server";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { app } from "../config";
import { resolveConversation } from "../conversation-entry";
import { chatService } from "../service";
import { type ConversationContext, readConversation } from "../service/access";
import { openParticipant } from "../service/read-state";
import * as resources from "../service/resource-access";
import { messageFixtures } from "./messages.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
suite("conversation permission snapshots", () => {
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
    upload: (context: ConversationContext) =>
      chatService.attachments.upload({ ...context, filename: "file.txt", mimeType: "text/plain", content: new Uint8Array() }),
    download: (context: ConversationContext) => chatService.attachments.download({ ...context, attachmentId: "File01" }),
    discard: (context: ConversationContext) => chatService.attachments.discard({ ...context, attachmentId: "File01" }),
  };

  test("every service rejects empty, denied and unrelated snapshots without SQL", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const snapshots = [
      await resolvePermissionSet(owner.context, {}),
      await resolvePermissionSet(owner.context, { member: [], discovery: [], provider: [] }),
      await resolvePermissionSet(owner.context, { unrelated: [] }),
    ];
    const meter = await meterSql();
    try {
      for (const [name, run] of Object.entries(calls)) {
        for (const permissions of snapshots) {
          const statements = await meter.during(async () => {
            // @ts-expect-error Empty or unrelated keys are also rejected at compile time.
            const result = await run({ ...owner.context, kind: "chat", conversationId: chat.shortId, permissions });
            expect(result.ok, name).toBe(false);
          });
          expect(statements, name).toEqual([]);
        }
      }
    } finally {
      await meter.close();
    }
  });

  test("read and write snapshots cannot enter services requiring a higher tier", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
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
        const permissions = await resolvePermissionSet(owner.context, { member: { atLeast: level }, discovery: [], provider: [] });
        for (const [name, run] of Object.entries(calls)) {
          if (!adminOnly.has(name) && !(level === "read" && writeOnly.has(name))) continue;
          const statements = await meter.during(async () => {
            const result = await run({ ...owner.context, kind: "chat", conversationId: chat.shortId, permissions });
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
    const permissions = await resolvePermissionSet(owner.context, {
      member: { atLeast: "admin" },
      discovery: { atLeast: "admin" },
      provider: [],
    });
    const meter = await meterSql();
    try {
      for (const [name, run] of Object.entries(calls)) {
        const statements = await meter.during(async () => {
          expect((await run({ ...owner.context, kind: "system", conversationId: chat.shortId, permissions })).ok, name).toBe(false);
        });
        expect(statements, name).toEqual([]);
      }
    } finally {
      await meter.close();
    }
  });

  test("discovery alone cannot change member-only personal state", async () => {
    const owner = await f.person();
    const permissions = await resolvePermissionSet(owner.context, { member: [], discovery: { atLeast: "read" }, provider: [] });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(
          await chatService.personal.update({
            ...owner.context,
            kind: "chat",
            conversationId: "Chat01",
            permissions,
            input: { archived: true },
          }),
        ).toMatchObject({ ok: false, error: { status: 403 } });
      });
      expect(statements).toEqual([]);
    } finally {
      await meter.close();
    }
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
