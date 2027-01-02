import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { redis } from "@k2b/cloud";
import { ServiceAccountCredentialSchema, ServiceAccountSchema, UserSchema } from "@k2b/cloud/contracts";
import * as cloudServer from "@k2b/cloud/server";
import * as platform from "@k2b/cloud/services";
import { stubConnections } from "../../../../../../scripts/fixtures/platform";
import { factsOfSort } from "../../../../../../scripts/fixtures/service-account-facts";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { app } from "../config";
import * as entry from "../conversation-entry";
import { chatService } from "../service";
import type { ChatContext } from "../service/access";
import { ConversationSchema, ReadAllSchema } from "../service/contracts";
import { chatLive } from "../service/live";
import chatApi from ".";

useUnitClients();

const noThreads = { general: { unread: 0, lastMessage: null }, items: [] };

const userId = "11111111-1111-4111-8111-111111111111";
const account = ServiceAccountSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  name: "API account",
  owner: { kind: "organization" },
  access: "own",
  managedBy: null,
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2026-10-09T00:00:00Z",
});
const credential = {
  ...ServiceAccountCredentialSchema.parse({
    id: "33333333-3333-4333-8333-333333333333",
    serviceAccountId: account.id,
    name: "API key",
    kind: "api_token",
    status: "active",
    tokenPrefix: "test",
    scopes: ["openid", "read"],
    expiresAt: null,
    createdAt: "2026-10-09T00:00:00Z",
    createdBy: null,
    lastUsedAt: null,
    revokedAt: null,
    revokedBy: null,
  }),
  state: "active" as const,
};
const person = UserSchema.parse({
  id: userId,
  uid: "lea",
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: "Lea",
  sn: "Example",
  displayName: "Lea Example",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
const authenticate = (delegated = false) =>
  spyOn(platform.serviceAccountCredentials, "authenticateApiToken").mockResolvedValue({
    credential: { ...credential, scopes: ["openid", "read", "admin"] },
    serviceAccount: delegated ? { ...account, ...factsOfSort("user_delegated", { userId: userId }) } : account,
    delegatedUser: delegated ? person : null,
  });
const post = (path: string, body: unknown, locale = "en") =>
  chatApi.request(path, {
    method: "POST",
    headers: { authorization: "Bearer test-key", "content-type": "application/json", "accept-language": locale },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  stubConnections();
  spyOn(app.settings, "get").mockResolvedValue(true);
  spyOn(cloudServer, "getEffectivePermissions").mockResolvedValue(["admin", "none"]);
  spyOn(entry, "resolveConversation").mockImplementation(async (input) => ({
    ok: true,
    data: {
      ...input,
      permissions: cloudServer.createPermissionContext<ChatContext>(
        { actor: input.actor, accessSubject: input.accessSubject, credentialKind: "invocation", scopes: [] },
        { entry: input },
      ),
    },
  }));
  spyOn(platform, "get").mockResolvedValue(60);
  spyOn(redis, "send").mockResolvedValue([1, 0, "1"]);
  spyOn(platform.serviceAccountCredentials, "isApiToken").mockReturnValue(true);
});
afterEach(() => mock.restore());

test("notification preferences and follows require authentication before reaching a service", async () => {
  const read = spyOn(chatService.notificationPreferences, "get");
  const write = spyOn(chatService.notificationPreferences, "set");
  const follow = spyOn(chatService.threadFollows, "set");
  for (const [path, method, body] of [
    ["/conversations/abcdef/notifications", "GET", undefined],
    ["/conversations/abcdef/notifications", "PUT", { level: "all" }],
    ["/conversations/abcdef/threads/ghijkl/follow", "PUT", undefined],
    ["/conversations/abcdef/threads/ghijkl/follow", "DELETE", undefined],
  ] as const) {
    const response = await chatApi.request(path, {
      method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    expect(response.status).toBe(401);
  }
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(follow).not.toHaveBeenCalled();
});

test("admits a service account to the service and returns the localized personal-account creation requirement", async () => {
  authenticate();
  const response = await post("/conversations", {}, "de-DE");
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ code: "BAD_INPUT", message: "Erstelle Chats mit einem persönlichen Konto." });
});
test("forwards the acting account, delegated subject, and request locale to member mutations", async () => {
  authenticate(true);
  const add = spyOn(chatService.conversations.members, "add").mockResolvedValue({ ok: true, data: { added: 1 } });
  const response = await post("/conversations/abcdef/members", { members: [{ type: "user", userId: userId }] }, "de");
  expect(response.status).toBe(200);
  expect(add).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: "abcdef",
      locale: "de",
      actor: expect.objectContaining({ kind: "service_account", delegatedUser: person }),
      accessSubject: { type: "user", userId },
      input: { members: [{ type: "user", userId: userId }] },
    }),
  );
});
test("maps creation and duplicate outcomes to 201 and 200", async () => {
  authenticate(true);
  const create = spyOn(chatService.conversations, "create");
  create.mockResolvedValueOnce({ ok: true, data: { outcome: "existing", matches: [] } });
  expect((await post("/conversations", {})).status).toBe(200);
  create.mockResolvedValueOnce({
    ok: true,
    data: {
      outcome: "created",
      conversation: {
        notifications: null,
        mentionsUnread: 0,
        threads: 0,
        channel: false,
        member: true,
        id: "abcdef",
        name: null,
        icon: null,
        purpose: null,
        title: "You",
        memberCount: 1,
        unread: 0,
        read: { lastReadSeq: null, unreadFromSeq: null, joinedSeq: 0 },
        archived: false,
        pinnedRank: null,
        withGuests: false,
        peerDeactivated: false,
        lastMessage: null,
        rev: 1,
        permission: "admin",
        createdAt: "2026-10-09T00:00:00Z",
        lastActivityAt: "2026-10-09T00:00:00Z",
      },
    },
  });
  expect((await post("/conversations", {})).status).toBe(201);
});
test("returns the service's rate-limit error as 429", async () => {
  authenticate(true);
  spyOn(chatService.conversations, "create").mockResolvedValue({
    ok: false,
    code: "RATE_LIMITED",
    error: "Try again later.",
    status: 429,
  });
  const response = await post("/conversations", {});
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ code: "RATE_LIMITED", message: "Try again later." });
});
test("localizes invalid inputs and rejects them before the service", async () => {
  authenticate(true);
  const create = spyOn(chatService.conversations, "create");
  const response = await post("/conversations", { members: Array(101).fill({ type: "user", userId }) }, "de");
  expect(response.status).toBe(400);
  expect((await response.json()).message).toBe("Prüfe die Chat-Angaben, Mitglieds-IDs und Anfragegrenzen.");
  expect(create).not.toHaveBeenCalled();
});
test("requires authentication for all conversation routes", async () => {
  const get = spyOn(chatService.conversations, "get");
  const response = await chatApi.request("/conversations/abcdef");
  expect(response.status).toBe(401);
  expect(get).not.toHaveBeenCalled();
});

const textMessage = {
  reactions: [],
  mentions: [],
  refs: [],
  attachments: [],
  thread: null,
  replyTo: null,
  id: "0123456789",
  conversationId: "abcdef",
  seq: 1,
  rev: 1,
  kind: "text" as const,
  author: { type: "user" as const, id: userId, name: "Lea Example" },
  body: " **Hello** ",
  system: null,
  createdAt: "2026-10-12T00:00:00.000Z",
  systemText: null,
};
test("message POST returns the shared view with 201 or 200 and forwards the delegated subject", async () => {
  authenticate(true);
  const send = spyOn(chatService.messages, "send");
  send.mockResolvedValueOnce({ ok: true, data: { message: textMessage, created: true } });
  const response = await post("/conversations/abcdef/messages", { clientId: "retry", body: textMessage.body }, "de");
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(textMessage);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      locale: "de",
      accessSubject: { type: "user", userId },
      input: { clientId: "retry", body: textMessage.body },
    }),
  );
  send.mockResolvedValueOnce({ ok: true, data: { message: textMessage, created: false } });
  expect((await post("/conversations/abcdef/messages", { clientId: "retry", body: "different" })).status).toBe(200);
});
test("message limits set the service's whole-second Retry-After header", async () => {
  authenticate(true);
  spyOn(chatService.messages, "send").mockResolvedValue({
    ok: false,
    error: "Try again later.",
    status: 429,
    code: "RATE_LIMITED",
    retryAfter: 4,
  });
  const response = await post("/conversations/abcdef/messages", { clientId: "limited", body: "Hello" });
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("4");
  expect(await response.json()).toEqual({ code: "RATE_LIMITED", message: "Try again later." });
});
test("rejects invalid message body and conflicting history cursors before the service", async () => {
  authenticate(true);
  const send = spyOn(chatService.messages, "send");
  const list = spyOn(chatService.messages, "list");
  expect((await post("/conversations/abcdef/messages", { clientId: "bad id", body: "Hello" })).status).toBe(400);
  const response = await chatApi.request("/conversations/abcdef/messages?before=1&after=2", {
    headers: { authorization: "Bearer test-key" },
  });
  expect(response.status).toBe(400);
  expect(send).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
});

test("snapshot reads the cursor before history and tolerates invalid message links", async () => {
  authenticate(true);
  const conversation = ConversationSchema.parse({
    notifications: null,
    mentionsUnread: 0,
    threads: 0,
    channel: false,
    member: true,
    id: "abcdef",
    name: null,
    title: "You",
    icon: null,
    purpose: null,
    memberCount: 1,
    unread: 0,
    read: { lastReadSeq: null, unreadFromSeq: null, joinedSeq: 0 },
    archived: false,
    pinnedRank: null,
    withGuests: false,
    peerDeactivated: false,
    lastMessage: null,
    rev: 1,
    permission: "admin",
    createdAt: textMessage.createdAt,
    lastActivityAt: textMessage.createdAt,
  });
  const data = { threads: noThreads, conversation, page: { items: [textMessage], rev: 1, seqHead: 1, from: 1, to: 1 }, focus: null };
  const order: string[] = [];
  spyOn(entry, "resolveConversation").mockImplementation(async (input) => {
    order.push("admission");
    return {
      ok: true,
      data: {
        ...input,
        permissions: cloudServer.createPermissionContext<ChatContext>(
          { actor: input.actor, accessSubject: input.accessSubject, credentialKind: "invocation", scopes: [] },
          { entry: input },
        ),
      },
    };
  });
  spyOn(chatLive, "cursor").mockImplementation(async () => {
    order.push("cursor");
    return "before-snapshot";
  });
  const snapshot = spyOn(chatService.messages, "snapshot").mockImplementation(async () => {
    order.push("snapshot");
    return { ok: true, data };
  });
  for (const message of ["bad!", "x".repeat(65)]) {
    const response = await chatApi.request(`/conversations/abcdef/snapshot?message=${message}`, {
      headers: { authorization: "Bearer test-key" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cursor: "before-snapshot", ...data });
  }
  expect(order).toEqual(["cursor", "admission", "snapshot", "cursor", "admission", "snapshot"]);
  expect(snapshot).toHaveBeenNthCalledWith(1, expect.objectContaining({ conversationId: "abcdef", messageId: "bad!" }));
  expect(snapshot).toHaveBeenNthCalledWith(2, expect.objectContaining({ conversationId: "abcdef", messageId: undefined }));
});

test("snapshot maps inaccessible chats to the service's 404 body", async () => {
  authenticate(true);
  spyOn(chatLive, "cursor").mockResolvedValue("before-snapshot");
  spyOn(chatService.messages, "snapshot").mockResolvedValue({
    ok: false,
    error: { code: "NOT_FOUND", status: 404, message: "Chat not found." },
  });
  const response = await chatApi.request("/conversations/abcdef/snapshot", { headers: { authorization: "Bearer test-key" } });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ code: "NOT_FOUND", message: "Chat not found." });
});

test("people admits only authenticated requests and lists nobody to an account of an object", async () => {
  expect((await chatApi.request("/people")).status).toBe(401);
  spyOn(platform.serviceAccountCredentials, "authenticateApiToken").mockResolvedValue({
    credential,
    serviceAccount: {
      ...account,
      owner: { kind: "resource", ref: { type: "chat.conversation", id: "abcdef" } },
      access: "own",
      managedBy: null,
      appId: "chat",
      resourceType: "conversation",
      resourceId: "abcdef",
    },
    delegatedUser: null,
  });
  const response = await chatApi.request("/people", { headers: { authorization: "Bearer test-key" } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [], nextCursor: null });
});

test("people forwards trimmed search and a re-encoded strict cursor to the service", async () => {
  authenticate(true);
  const people = spyOn(chatService.conversations, "people").mockResolvedValue({ ok: true, data: { items: [], nextCursor: null } });
  const cursor = JSON.stringify({ name: "lea", id: userId });
  const response = await chatApi.request(`/people?search=%20Lea%20&cursor=${encodeURIComponent(cursor)}`, {
    headers: { authorization: "Bearer test-key" },
  });
  expect(response.status).toBe(200);
  expect(people).toHaveBeenCalledWith(
    expect.objectContaining({ accessSubject: { type: "user", userId }, query: { search: "Lea", cursor } }),
  );
});

test("account preferences require a credential that may read", async () => {
  for (const serviceAccount of [
    { ...account, ...factsOfSort("resource_bound" as const), appId: "chat", resourceType: "conversation", resourceId: "abcdef" },
    account,
  ]) {
    spyOn(platform.serviceAccountCredentials, "authenticateApiToken").mockResolvedValue({
      credential: { ...credential, scopes: ["openid"] },
      serviceAccount,
      delegatedUser: null,
    });
    for (const method of ["GET", "PUT"]) {
      const response = await chatApi.request("/preferences", {
        method,
        headers: { authorization: "Bearer test-key", "content-type": "application/json" },
        ...(method === "PUT" ? { body: JSON.stringify({ collapsed: ["pinned"] }) } : {}),
      });
      expect(response.status).toBe(403);
    }
    const personal = await chatApi.request("/conversations/abcdef/personal", {
      method: "PUT",
      headers: { authorization: "Bearer test-key", "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    expect(personal.status).toBe(403);
  }
});

test("passes the authenticated caller credential into system chat discovery", async () => {
  authenticate();
  const list = spyOn(chatService.systemChats, "list").mockResolvedValue({
    ok: true,
    data: { items: [], cursors: {}, skipped: [] },
  });
  const response = await chatApi.request("/system-chats?cursors=%7B%22inventory.collection%22%3A%22next%22%7D", {
    headers: { authorization: "Bearer test-key" },
  });
  expect(response.status).toBe(200);
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      caller: expect.objectContaining({ authorization: "Bearer test-key" }),
      query: { cursors: '{"inventory.collection":"next"}' },
    }),
  );
});

test("read-all continuation survives HTTP validation and the service's second parse", async () => {
  authenticate(true);
  const cursor = JSON.stringify({ at: "2026-10-01T00:00:00.000123Z", id: "abcdef", thread: "" });
  const read = spyOn(chatService.readState, "readAll").mockImplementation(async ({ input }) => {
    expect(ReadAllSchema.parse(input)).toEqual({ confirmed: true, cursor: JSON.parse(cursor) });
    return { ok: true, data: { outcome: "done", marked: 0, more: true, nextCursor: cursor } };
  });
  const response = await post("/conversations/read-all", { confirmed: true, cursor });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ outcome: "done", marked: 0, more: true, nextCursor: cursor });
  expect(read).toHaveBeenCalledTimes(1);
});

const attachment = {
  id: "att001",
  name: "picture.png",
  mimeType: "image/png",
  size: 3,
  kind: "image" as const,
  width: 1,
  height: 1,
  href: "/api/chat/conversations/abcdef/attachments/att001",
};
test("multipart upload forwards file bytes, thread, delegated subject and locale to the same service", async () => {
  authenticate(true);
  const upload = spyOn(chatService.attachments, "upload").mockResolvedValue({ ok: true, data: attachment });
  const form = new FormData();
  form.append("file", new File([new Uint8Array([1, 2, 3])], "picture.png", { type: "image/png" }));
  form.append("thread", "thread");
  const response = await chatApi.request("/conversations/abcdef/attachments", {
    method: "POST",
    headers: { authorization: "Bearer test-key", "accept-language": "de-DE" },
    body: form,
  });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(attachment);
  expect(upload).toHaveBeenCalledWith(
    expect.objectContaining({
      actor: expect.objectContaining({ kind: "service_account", delegatedUser: person }),
      accessSubject: { type: "user", userId },
      locale: "de-DE",
      conversationId: "abcdef",
      thread: "thread",
      filename: "picture.png",
      mimeType: "image/png",
      content: new Uint8Array([1, 2, 3]),
    }),
  );
});
test("oversized multipart content length fails before the upload service", async () => {
  authenticate();
  const upload = spyOn(chatService.attachments, "upload");
  const response = await chatApi.request("/conversations/abcdef/attachments", {
    method: "POST",
    headers: { authorization: "Bearer test-key", "content-length": String(10 * 1024 * 1024 + 65537) },
    body: "x",
  });
  expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ code: "ATTACHMENT_TOO_LARGE" });
  expect(upload).not.toHaveBeenCalled();
});
test("download forwards access context and streams the authorized bytes with restrictive headers", async () => {
  authenticate();
  const download = spyOn(chatService.attachments, "download").mockResolvedValue({
    ok: true,
    data: {
      attachment,
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        },
      }),
    },
  });
  const response = await chatApi.request("/conversations/abcdef/attachments/att001", { headers: { authorization: "Bearer test-key" } });
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("content-disposition")).toStartWith("inline;");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-security-policy")).toContain("sandbox");
  expect(download).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: "abcdef",
      attachmentId: "att001",
      accessSubject: { type: "service_account", serviceAccountId: account.id },
    }),
  );
});
