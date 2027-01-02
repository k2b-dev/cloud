import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { createAccess } from "@k2b/cloud/server";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { createTestBrowserSignIn, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import * as settings from "@k2b/cloud/services/settings";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import type { SQLQuery } from "bun";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { signedInLimit } from "../../../../../../scripts/fixtures/personal-api-keys";
import { mailCapabilities } from "../capabilities";
import { MailboxListInputSchema } from "../capability-contracts";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { getMailboxAccess, grantMailboxAccess, listMailboxAccessMembers, updateMailboxAccess } from "../service/access";
import { accountSorts, type Caller } from "../service/account-sorts.test-fixture";
import type { MailRequestContext } from "../service/auth";
import { loadAssignmentReviewChange } from "../service/capability-review-readers";
import { createConversationComment } from "../service/collaboration";
import { listLapsedAssignees } from "../service/collaborators";
import { commandStillAuthorized, type StoredCommandAuthorization } from "../service/command-authorization";
import { keepConversation } from "../service/conversation-keeps";
import { mailboxLiveKeys } from "../service/live-channels";
import { createMailbox } from "../service/mailboxes";
import app from ".";

// The production API stack includes the Valkey-backed rate limit, so these requests need all three services.
const suite = suiteFor("database", "nats", "valkey");

const userFor = (row: { id: string; uid: string }): User => ({
  id: row.id,
  uid: row.uid,
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: row.uid,
  sn: "Test",
  displayName: row.uid,
  mail: `${row.uid}@example.test`,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});

suite("Mail REST access for service-account credentials", () => {
  // The tests share one owner, and a signed-in person has one budget per second whatever address the request comes from.
  useTestSettings({ "security.rate_limit_per_second": 1000 });

  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const accountIds: string[] = [];
  let ownerCookie: string;
  let mailboxId = "";
  let mailboxShortId = "";
  let owner: User;
  const { addCaller, cleanUp } = accountSorts("mail-assignee");

  const insertAccount = async (name: string, boundMailboxId?: string, kind: "agent" | "standalone" = "agent") => {
    const [row] = boundMailboxId
      ? await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
          VALUES (${name}, 'resource_bound', 'mail', 'mailbox', ${boundMailboxId}) RETURNING id`
      : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
          VALUES (${name}, ${kind}) RETURNING id`;
    if (!row) throw new Error("Service account was not created");
    accountIds.push(row.id);
    return row.id;
  };

  const grant = async (serviceAccountId: string, permission: "read" | "write" | "admin") => {
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${serviceAccountId}::uuid, ${permission}) RETURNING id`;
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${access!.id}::uuid)`;
  };

  const tokenFor = async (serviceAccountId: string, scopes: string[] | null) => {
    const created = await serviceAccountCredentials.createApiToken({
      serviceAccountId,
      name: `test ${scopes?.join(" ") ?? "without scopes"}`,
      scopes,
    });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.token;
  };

  const call = (token: string, path: string, init?: { method?: string; body?: unknown }) =>
    app.request(path, {
      method: init?.method ?? "GET",
      headers: {
        ...(token === "owner-session" ? { cookie: ownerCookie } : { authorization: `Bearer ${token}` }),
        "x-forwarded-for": uniqueCallerAddress(),
        ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

  /** Runs `mailbox.list` the way an Assistant or MCP invocation does, as the credential behind `token`. */
  const capabilityMailboxes = async (token: string, minimumPermission: "read" | "write") => {
    const authenticated = await serviceAccountCredentials.authenticateApiToken(token);
    if (!authenticated) throw new Error("Test token did not authenticate");
    const context: CapabilityExecutionContext = withAuthority({
      actor: {
        kind: "service_account",
        serviceAccount: authenticated.serviceAccount,
        delegatedUser: null,
        ...signedInLimit(authenticated.credential),
        credentialId: authenticated.credential.id,
        credentialExpiresAt: authenticated.credential.expiresAt,
      },
      accessSubject: { type: "service_account", serviceAccountId: authenticated.serviceAccount.id },
      user: null,
      locale: "en",
      requestId: `mail-agent-capability-${suffix}`,
      origin: "assistant",
      signal: new AbortController().signal,
    });
    const list = mailCapabilities.queries?.["mailbox.list"];
    if (!list) throw new Error("mailbox.list is not defined");
    const result = await list.run(MailboxListInputSchema.parse({ minimumPermission }), context);
    if (!result.ok) throw new Error(result.error.message);
    return result.data.data.map((mailbox) => mailbox.permission);
  };

  let tagCount = 0;
  const createTag = (token: string) =>
    call(token, `/mailboxes/${mailboxShortId}/local-tags`, {
      method: "POST",
      body: { name: `Tag ${suffix} ${++tagCount}`, color: "#336699" },
    });

  const listedPermission = async (token: string) => {
    const response = await call(token, "/mailboxes");
    expect(response.status).toBe(200);
    const listed = (await response.json()) as { id: string; permission: string }[];
    return listed.find((mailbox) => mailbox.id === mailboxShortId)?.permission ?? null;
  };

  beforeAll(async () => {
    const rows = await sql<{ id: string; uid: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`mail-agent-owner-${suffix}`}, 'local', 'user', 'Owner', false)
      RETURNING id, uid
    `;
    const [ownerRow] = rows;
    if (!ownerRow) throw new Error("Failed to create the mailbox owner");
    owner = userFor(ownerRow);
    userIds.push(owner.id);
    ownerCookie = `session_token=${await createTestSession(owner.id)}`;

    const ownerContext: MailRequestContext = {
      actor: { kind: "user", user: owner },
      accessSubject: { type: "user", userId: owner.id },
      requestId: `mail-agent-access-${suffix}`,
    };
    const mailbox = await createMailbox(ownerContext, { name: `Agent access ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    mailboxShortId = row!.short_id;
  });

  afterAll(async () => {
    if (mailboxId) await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    await cleanUp();
    const delegated = await sql<{ id: string }[]>`
      SELECT id FROM auth.service_accounts WHERE delegated_user_id IN ${sql(userIds.length ? userIds : [crypto.randomUUID()])}`;
    for (const id of [...accountIds, ...delegated.map((account) => account.id)]) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
      await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
    if (userIds.length) await sql`DELETE FROM auth.users WHERE id IN ${sql(userIds)}`;
  });

  test("normal mailbox shares set and switch Code View/Edit but refuse Manage", async () => {
    const { id: codeId } = await insertCodeAccount(`demo.item:mailbox-${suffix}`);
    accountIds.push(codeId);
    const context = { actor: { kind: "user" as const, user: owner }, accessSubject: { type: "user" as const, userId: owner.id } };
    expect(
      await grantMailboxAccess({
        context,
        mailboxId,
        principal: { type: "service_account", serviceAccountId: codeId },
        permission: "admin",
      }),
    ).toMatchObject({ ok: false, error: { status: 400 } });
    expect(await sql`SELECT id FROM auth.access WHERE service_account_id = ${codeId}::uuid`).toHaveLength(0);
    const result = await grantMailboxAccess({
      context,
      mailboxId,
      principal: { type: "service_account", serviceAccountId: codeId },
      permission: "read",
    });
    if (!result.ok) throw new Error(result.error.message);
    for (const permission of ["write", "read"] as const) {
      expect((await updateMailboxAccess({ context, mailboxId, accessId: result.data.id, permission })).ok).toBe(true);
      expect(await sql<{ permission: string }[]>`SELECT permission FROM auth.access WHERE service_account_id = ${codeId}::uuid`).toEqual([
        { permission },
      ]);
    }
    expect((await updateMailboxAccess({ context, mailboxId, accessId: result.data.id, permission: "admin" })).ok).toBe(false);
    // A Code grant cannot substitute for the mailbox's ordinary manager.
    const [ownerGrant] = await sql<{ id: string }[]>`SELECT a.id FROM auth.access a
      JOIN mail.mailbox_access link ON link.access_id = a.id
      WHERE link.mailbox_id = ${mailboxId}::uuid AND a.user_id = ${owner.id}::uuid`;
    if (!ownerGrant) throw new Error("Missing owner grant");
    const lowered = await updateMailboxAccess({
      context: { actor: { kind: "user", user: owner }, accessSubject: { type: "user", userId: owner.id } },
      mailboxId,
      accessId: ownerGrant.id,
      permission: "write",
    });
    expect(lowered.ok).toBe(false);
    await sql`DELETE FROM auth.access WHERE service_account_id = ${codeId}::uuid`;
  });

  test("an agent token caps the agent's grant to its scopes", async () => {
    const agent = await insertAccount(`Mail agent ${suffix}`);
    await grant(agent, "write");

    const readOnly = await tokenFor(agent, ["read"]);
    expect((await call(readOnly, `/mailboxes/${mailboxShortId}`)).status).toBe(200);
    expect(await listedPermission(readOnly)).toBe("read");
    expect((await createTag(readOnly)).status).toBe(403);
    expect(await capabilityMailboxes(readOnly, "read")).toEqual(["read"]);
    expect(await capabilityMailboxes(readOnly, "write")).toEqual([]);

    const readWrite = await tokenFor(agent, ["read", "write"]);
    expect(await listedPermission(readWrite)).toBe("write");
    expect((await createTag(readWrite)).status).toBe(200);
    expect(await capabilityMailboxes(readWrite, "write")).toEqual(["write"]);

    // Scopes never raise a grant: an admin-scoped token still acts with the write grant.
    const adminScoped = await tokenFor(agent, ["admin"]);
    expect(await listedPermission(adminScoped)).toBe("write");
    expect((await call(adminScoped, `/mailboxes/${mailboxShortId}/access`)).status).toBe(403);

    // A token without a Mail scope reaches nothing; the mailbox answers it like an unknown one.
    const openidOnly = await tokenFor(agent, ["openid"]);
    expect(await listedPermission(openidOnly)).toBeNull();
    expect((await call(openidOnly, `/mailboxes/${mailboxShortId}`)).status).toBe(404);
  });

  test("a resource-bound key keeps its binding and its scope cap", async () => {
    const bound = await insertAccount(`Mail bound ${suffix}`, mailboxId);
    await grant(bound, "write");

    expect((await createTag(await tokenFor(bound, ["mail:read"]))).status).toBe(403);
    const writer = await tokenFor(bound, ["mail:write"]);
    expect(await listedPermission(writer)).toBe("write");
    expect((await createTag(writer)).status).toBe(200);
  });

  test("an agent pins and hides mailboxes for itself, like a person, and loses them with its account", async () => {
    const agent = await insertAccount(`Mail tidy agent ${suffix}`);
    await grant(agent, "read");
    const readToken = await tokenFor(agent, ["mail:read"]);
    expect((await call(readToken, `/mailboxes/${mailboxShortId}/preference`, { method: "PATCH", body: { hidden: true } })).status).toBe(
      403,
    );
    expect(await sql`SELECT 1 FROM mail.personal_mailbox_preferences WHERE service_account_id = ${agent}::uuid`).toHaveLength(0);
    const token = await tokenFor(agent, ["mail:write"]);
    const preferences = async (bearer: string) => {
      const response = await call(bearer, "/mailboxes/preferences");
      expect(response.status).toBe(200);
      return response.json();
    };

    const hidden = await call(token, `/mailboxes/${mailboxShortId}/preference`, { method: "PATCH", body: { hidden: true } });
    expect(hidden.status).toBe(200);
    expect(await hidden.json()).toEqual({ pinned: false, hidden: true });
    expect(await preferences(token)).toEqual({ pinnedMailboxIds: [], hiddenMailboxIds: [mailboxShortId] });
    // The owner's overview is the owner's own; a personal API key acts as the owner.
    expect(await preferences("owner-session")).toEqual({ pinnedMailboxIds: [], hiddenMailboxIds: [] });
    const personal = await serviceAccountCredentials.createUserApiToken({
      user: owner,
      browserSignIn: await createTestBrowserSignIn(owner.id),
      name: `personal preferences ${suffix}`,
    });
    if (!personal.ok) throw new Error(personal.error.message);
    expect(
      (await call(personal.data.token, `/mailboxes/${mailboxShortId}/preference`, { method: "PATCH", body: { pinned: true } })).status,
    ).toBe(200);
    expect(await preferences("owner-session")).toEqual({ pinnedMailboxIds: [mailboxShortId], hiddenMailboxIds: [] });

    // A credential without a Mail scope cannot change preferences or read the mailbox.
    const openidOnly = await tokenFor(agent, ["openid"]);
    expect((await call(openidOnly, `/mailboxes/${mailboxShortId}/preference`, { method: "PATCH", body: { pinned: true } })).status).toBe(
      403,
    );
    expect(await preferences(openidOnly)).toEqual({ pinnedMailboxIds: [], hiddenMailboxIds: [] });

    await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${agent}::uuid`;
    await sql`DELETE FROM auth.access WHERE service_account_id = ${agent}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${agent}::uuid`;
    const [left] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM mail.personal_mailbox_preferences WHERE service_account_id = ${agent}::uuid`;
    expect(left?.count).toBe(0);
  });

  test("user sessions and personal API keys keep acting with the user's grant", async () => {
    expect(await listedPermission("owner-session")).toBe("admin");
    expect((await createTag("owner-session")).status).toBe(200);

    // A personal key is minted without scopes and acts as its user.
    const personal = await serviceAccountCredentials.createUserApiToken({
      user: owner,
      browserSignIn: await createTestBrowserSignIn(owner.id),
      name: `personal ${suffix}`,
    });
    if (!personal.ok) throw new Error(personal.error.message);
    expect(personal.data.credential.scopes).toBeNull();
    expect(await listedPermission(personal.data.token)).toBe("admin");
    expect((await createTag(personal.data.token)).status).toBe(200);
  });
  // Real message placements make list, search, focus, and worker authorization exercise their SQL boundaries.
  const conversationFixture = async (label: string) => {
    const stamp = new Date("2026-10-01T12:00:00.000Z");
    const [resource] = await sql<{ id: string }[]>`INSERT INTO mail.remote_resources
      (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"a".repeat(64)}, 'active')
      ON CONFLICT (mailbox_id) DO UPDATE SET mailbox_id = EXCLUDED.mailbox_id RETURNING id`;
    const [folder] = await sql<{ id: string }[]>`INSERT INTO mail.folders
      (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, ${label}, 'Inbox', 'inbox', 'current') RETURNING id`;
    const [conversation] = await sql<{ id: string; short_id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, participant_summary, latest_inbound_at, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${label}, 'customer@example.test', ${stamp}, ${stamp}) RETURNING id, short_id`;
    const [message] = await sql<{ id: string; short_id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status, plain_text)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${label}-${suffix}@example.test>`}, ${label}, ${label.toLowerCase()},
        ${stamp}, 1, ${new Bun.CryptoHasher("sha256").update(label).digest("hex")}, 'complete', ${label}) RETURNING id, short_id`;
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, email, normalized_email)
      VALUES (${message!.id}::uuid, 'from', 0, 'customer@example.test', 'customer@example.test')`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0)`;
    const [ref] = await sql<{ id: string }[]>`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${folder!.id}::uuid, ${message!.id}::uuid, 1, 1) RETURNING id`;
    await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags)
      VALUES (${ref!.id}::uuid, ${folder!.id}::uuid, ${message!.id}::uuid, ARRAY[]::text[])`;
    return { id: conversation!.id, shortId: conversation!.short_id, messageId: message!.short_id, refId: ref!.id };
  };

  const assignTo = async (body: { conversationIds: string[]; assigneeUserIds: string[]; mode: "add" | "remove" | "replace" }) => {
    const response = await call("owner-session", `/mailboxes/${mailboxShortId}/conversations/assign`, { method: "POST", body });
    return { status: response.status, body: (await response.json()) as { assignees: { displayName: string }[] } };
  };
  /** The question before an assignment and its receipt, for the owner of the mailbox. */
  const ownerCapability = (): CapabilityExecutionContext =>
    withAuthority({
      actor: { kind: "user", user: owner },
      accessSubject: { type: "user", userId: owner.id },
      user: owner,
      target: { type: "mail.mailbox", id: mailboxShortId },
      locale: "en",
      requestId: `mail-assignment-names-${suffix}`,
      origin: "assistant",
      signal: new AbortController().signal,
    });

  for (const sort of ["person", "account of a person"] as const)
    for (const [path, ask] of [
      ["the answer to a removal", (id, found) => assignTo({ conversationIds: [found], assigneeUserIds: [id], mode: "remove" })],
      ["the answer to an addition", (id) => assignTo({ conversationIds: ["Nobody"], assigneeUserIds: [id], mode: "add" })],
      ["the answer to a replacement", (id) => assignTo({ conversationIds: ["Nobody"], assigneeUserIds: [id], mode: "replace" })],
      [
        "the question about one conversation",
        (id, found) =>
          mailCapabilities.actions["conversation.assign"].review(
            { conversationId: found, assigneeUserIds: [id], mode: "remove" },
            ownerCapability(),
          ),
      ],
      [
        "the question about several conversations",
        (id, found) =>
          mailCapabilities.actions["conversation.assign.batch"].review(
            { conversationIds: [found], assigneeUserIds: [id], mode: "remove" },
            ownerCapability(),
          ),
      ],
      [
        "the receipt",
        (id, found) =>
          mailCapabilities.actions["conversation.assign.batch"].run(
            { conversationIds: [found], assigneeUserIds: [id], mode: "remove" },
            ownerCapability(),
          ),
      ],
    ] as [string, (id: string, found: string) => Promise<unknown>][])
      test(`an assignment names only who is assigned to one of these conversations: ${sort}, ${path}`, async () => {
        const unique = crypto.randomUUID().slice(0, 8);
        const facts = {
          name: `Name ${unique}`,
          uid: `uid-${unique}`,
          mail: `mail-${unique}@example.test`,
          avatar: new Bun.CryptoHasher("sha256").update(unique).digest("hex"),
        };
        const [person] = await sql<
          { id: string }[]
        >`INSERT INTO auth.users (uid, provider, profile, display_name, mail, avatar_data_url, avatar_hash)
          VALUES (${facts.uid}, 'local', 'user', ${facts.name}, ${facts.mail}, 'data:image/webp;base64,AA==', ${facts.avatar}) RETURNING id`;
        userIds.push(person!.id);
        let id = person!.id;
        if (sort === "account of a person") {
          const account = await serviceAccounts.createUserDelegated({ name: `Account ${unique}`, delegatedUserId: id });
          if (!account.ok) throw new Error(account.error.message);
          id = account.data.id;
        }
        const { shortId } = await conversationFixture(`Names ${unique}`);
        const answerFor = async (asked: string) => JSON.stringify(await ask(asked, shortId)).replaceAll(asked, "<id>");
        const answer = await answerFor(id);
        for (const fact of [...Object.values(facts), `Account ${unique}`]) expect(answer).not.toContain(fact);
        expect(answer).toBe(await answerFor(crypto.randomUUID()));
      });

  test("an assignment names those who are assigned to one of these conversations", async () => {
    const [first, second] = [await conversationFixture("Named first"), await conversationFixture("Named second")];
    const both = [first.shortId, second.shortId];
    const [stranger] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`mail-stranger-${suffix}`}, 'local', 'user', 'Stranger') RETURNING id`;
    userIds.push(stranger!.id);
    const actions = mailCapabilities.actions;
    const names = (answer: Awaited<ReturnType<typeof assignTo>>) => answer.body.assignees.map(({ displayName }) => displayName);
    // Only the first one is assigned to somebody, and one of the conversations does not exist.
    expect(names(await assignTo({ conversationIds: [first.shortId, "Nobody"], assigneeUserIds: [owner.id], mode: "add" }))).toEqual([
      "Owner",
    ]);
    const removal = { assigneeUserIds: [owner.id, stranger!.id], mode: "remove" as const };
    const people = { slots: { people: { people: [{ name: "Owner", userId: owner.id }] } } };
    for (const review of [
      await actions["conversation.assign"].review({ ...removal, conversationId: first.shortId }, ownerCapability()),
      await actions["conversation.assign.batch"].review({ ...removal, conversationIds: both }, ownerCapability()),
    ]) {
      expect(review).toMatchObject({ ok: true, data: people });
      expect(JSON.stringify(review)).not.toContain("Stranger");
    }
    expect(names(await assignTo({ ...removal, conversationIds: both }))).toEqual(["Owner"]);
    // Nobody is assigned any more.
    expect(names(await assignTo({ ...removal, conversationIds: both }))).toEqual([]);

    expect(names(await assignTo({ conversationIds: both, assigneeUserIds: [owner.id], mode: "replace" }))).toEqual(["Owner"]);
    const run = await actions["conversation.assign.batch"].run({ ...removal, conversationIds: both }, ownerCapability());
    if (!run.ok) throw new Error(run.error.message);
    expect(JSON.stringify(run.data)).toContain("Remove assignees (Owner) on 2 conversation(s).");
    expect(JSON.stringify(run.data)).not.toContain("Stranger");
  });

  for (const [mode, times, left] of [
    ["remove", 1, 0],
    ["replace", 1, 1],
    ["add", 2, 1],
    ["replace", 2, 1],
    ["remove", 2, 0],
  ] as const)
    test(`an assignee ID counts the same in capital and small letters: ${mode}, written ${times === 1 ? "once" : "both ways"}`, async () => {
      const { id, shortId } = await conversationFixture(`Letters ${mode} ${times}`);
      const assigned = () => sql<{ principal_id: string; assigned_at: Date }[]>`
        SELECT principal_id, assigned_at FROM mail.conversation_assignees WHERE conversation_id = ${id}::uuid`;
      if (mode !== "add") await assignTo({ conversationIds: [shortId], assigneeUserIds: [owner.id], mode: "add" });
      const before = [...(await assigned())];
      const capital = owner.id.toUpperCase();
      const answer = await assignTo({ conversationIds: [shortId], assigneeUserIds: times === 1 ? [capital] : [capital, owner.id], mode });
      expect(answer.status).toBe(200);
      expect(answer.body.assignees.map(({ displayName }) => displayName)).toEqual(["Owner"]);
      const after = [...(await assigned())];
      expect(after.map((row) => row.principal_id)).toEqual(Array(left).fill(owner.id));
      if (mode === "replace") expect(after).toEqual(before);
    });

  const ownerContext = (): MailRequestContext => ({
    actor: { kind: "user", user: owner },
    accessSubject: { type: "user", userId: owner.id },
    requestId: `mail-assignee-${suffix}`,
  });
  const asOwner = async <T>(path: string, method: string, body?: unknown) => {
    const response = await call("owner-session", `/mailboxes/${mailboxShortId}${path}`, { method, body });
    return { status: response.status, body: (await response.json()) as T };
  };
  type Page = { items: { id: string; conversationId?: string }[] };
  type View = { id: string; revision: number; filter: { expression: unknown } };
  const asking = (userId: string) => ({ expression: { type: "assignee" as const, userId }, sort: "newest" as const });
  const share = async (caller: Caller, scope: "mailbox" | "assigned") => {
    const granted = await grantMailboxAccess({
      context: ownerContext(),
      mailboxId,
      principal: caller.principal,
      permission: "write",
      scope,
    });
    if (!granted.ok) throw new Error(granted.error.message);
  };

  // Everybody to whom a conversation can be assigned goes the whole way: preview, assign, find, keep as a view, remove, undo.
  for (const sort of ["person", "own", "object", "other object", "organization", "agent"] as const)
    for (const scope of ["mailbox", "assigned"] as const)
      test(`an assignee can be assigned, found and kept in a view, in both spellings of the ID: ${sort}, ${scope}`, async () => {
        const caller = await addCaller(
          sort,
          { shortId: mailboxShortId },
          sort === "person" ? {} : { person: { id: owner.id, context: ownerContext() } },
        );
        await share(caller, scope);
        const { shortId } = await conversationFixture(`Way ${sort} ${scope}`);
        const name = caller.account?.name ?? "Anna Example";
        const people = { people: [{ name, ...(caller.account ? {} : { userId: caller.id }) }] };
        const offered = await asOwner<{ id: string }[]>(`/assignable-users?search=${encodeURIComponent(name)}`, "GET");
        expect(offered.body.map(({ id }) => id)).toContain(caller.id);

        const single = mailCapabilities.actions["conversation.assign"];
        const batch = mailCapabilities.actions["conversation.assign.batch"];
        const path = `/conversations/${shortId}/collaboration`;
        const state = async () => (await asOwner<{ revision: number; assignees: { id: string }[] }>(path, "GET")).body;
        const assigned = async () => (await state()).assignees.map(({ id }) => id);
        const change = async (assigneeUserIds: string[]) =>
          (await asOwner(path, "PATCH", { expectedRevision: (await state()).revision, assigneeUserIds })).status;

        for (const ids of [[caller.id], [caller.id.toUpperCase()], [caller.id.toUpperCase(), caller.id]]) {
          for (const mode of ["add", "replace"] as const) {
            const one = single.input.parse({ conversationId: shortId, assigneeUserIds: ids, mode });
            const many = batch.input.parse({ conversationIds: [shortId], assigneeUserIds: ids, mode });
            for (const review of [await single.review(one, ownerCapability()), await batch.review(many, ownerCapability())])
              expect(review).toMatchObject({ ok: true, data: { slots: { people } } });
            const runs = [() => single.run(one, ownerCapability()), () => batch.run(many, ownerCapability())];
            for (const run of runs) {
              expect(await run()).toMatchObject({ ok: true, data: { receipt: { slots: { people } } } });
              expect(await assigned()).toEqual([caller.id]);
              expect(await change([])).toBe(200);
              expect(await assigned()).toEqual([]);
            }
          }
          // The change of one conversation, and undoing its removal.
          expect(await change(ids)).toBe(200);
          expect(await assigned()).toEqual([caller.id]);

          for (const id of ids) {
            const found = await asOwner<Page>("/search", "POST", asking(id));
            expect(found.body.items.map((item) => item.conversationId)).toEqual([shortId]);
            const search = mailCapabilities.queries["conversation.search"];
            const asked = await search.run(search.input.parse(asking(id)), ownerCapability());
            expect(asked.ok && asked.data.data.map((item) => item.ref.id)).toEqual([shortId]);
            for (const viewScope of ["private", "mailbox"] as const) {
              const view = { name: `View ${crypto.randomUUID()}`, scope: viewScope, filter: asking(id) };
              const created = await asOwner<View>("/saved-views", "POST", view);
              expect([created.status, created.body.filter]).toEqual([200, asking(caller.id)]);
              const updated = await asOwner<View>(`/saved-views/${created.body.id}`, "PATCH", {
                expectedRevision: created.body.revision,
                filter: asking(id),
              });
              expect([updated.status, updated.body.filter]).toEqual([200, asking(caller.id)]);
              const listed = await asOwner<Page>(`/saved-views/${created.body.id}/conversations`, "GET");
              expect(listed.body.items.map((item) => item.id)).toEqual([shortId]);
            }
          }

          const removal = { assigneeUserIds: ids, mode: "remove" as const };
          for (const run of [
            () => single.run(single.input.parse({ ...removal, conversationId: shortId }), ownerCapability()),
            () => batch.run(batch.input.parse({ ...removal, conversationIds: [shortId] }), ownerCapability()),
          ]) {
            expect(await change([caller.id])).toBe(200);
            expect(await run()).toMatchObject({ ok: true, data: { receipt: { slots: { people } } } });
            expect(await assigned()).toEqual([]);
          }
        }
      });

  test("preview, receipt, summary and answer of an assignment name the same people, each once", async () => {
    const mailbox = { shortId: mailboxShortId };
    const anna = await addCaller("person", mailbox);
    const program = await addCaller("own", mailbox, { person: { id: owner.id, context: ownerContext() } });
    const leaving = await addCaller("agent", mailbox);
    for (const caller of [anna, program, leaving]) await share(caller, "assigned");
    const conversations = [(await conversationFixture("Same names one")).shortId, (await conversationFixture("Same names two")).shortId];
    const [single, batch] = [mailCapabilities.actions["conversation.assign"], mailCapabilities.actions["conversation.assign.batch"]];
    const [ownerName, annaName, programName] = ["Owner", "Anna Example", program.account!.name];
    const stranger = crypto.randomUUID();
    const everybody = [owner.id, anna.id, program.id];

    type Change = { mode: "remove" | "replace"; asked: string[]; before: string[][]; names: string[] };
    const check = async ({ mode, asked, before, names }: Change) => {
      const ids = conversations.slice(0, before.length);
      const reset = async () => {
        for (const [index, assigneeUserIds] of before.entries())
          expect((await assignTo({ conversationIds: [ids[index]!], assigneeUserIds, mode: "replace" })).status).toBe(200);
      };
      const change = { mode, assigneeUserIds: asked };
      const many = batch.input.parse({ ...change, conversationIds: ids });
      const one = single.input.parse({ ...change, conversationId: ids[0] });
      for (const locale of ["en", "de"] as const) {
        const context = () => ({ ...ownerCapability(), locale });
        for (const action of [
          { review: () => batch.review(many, context()), run: () => batch.run(many, context()) },
          ...(ids.length === 1 ? [{ review: () => single.review(one, context()), run: () => single.run(one, context()) }] : []),
        ]) {
          await reset();
          const [review, run] = [await action.review(), await action.run()];
          if (!review.ok || !run.ok) throw new Error("The assignment was refused");
          for (const slots of [review.data.slots, run.data.receipt?.slots]) {
            const people = slots?.["people"];
            expect(people?.kind === "person" ? people.people.map(({ name }) => name) : []).toEqual(names);
            if (people?.kind === "person") expect(people.total).toBe(names.length);
          }
          if (names.length > 0) expect(run.data.summary).toContain(names.join(", "));
          expect(JSON.stringify([review.data, run.data])).not.toMatch(/Unknown|Unbekannt/);
        }
      }
      await reset();
      // What `cld mail assign` prints.
      const answer = await assignTo({ ...change, conversationIds: ids });
      expect(answer.body.assignees.map(({ displayName }) => displayName)).toEqual(names);
    };

    const remove = (asked: string[], before: string[][], names: string[]) => check({ mode: "remove", asked, before, names });
    await remove([owner.id], [[owner.id]], [ownerName]);
    await remove([owner.id], [everybody], [ownerName]);
    await remove([owner.id, stranger, anna.id], [[owner.id]], [ownerName]);
    await remove([program.id], [everybody], [programName]);
    await remove([owner.id.toUpperCase()], [[owner.id]], [ownerName]);
    await remove([owner.id, owner.id.toUpperCase(), owner.id], [everybody], [ownerName]);
    await remove([owner.id, anna.id, stranger], [[owner.id, anna.id], [owner.id]], [ownerName, annaName]);
    await check({ mode: "replace", asked: [anna.id], before: [everybody], names: [annaName] });
    await check({ mode: "replace", asked: [], before: [everybody], names: [] });

    // An assignment ends with the account, so a removal afterwards is not about it any more.
    expect((await assignTo({ conversationIds: conversations, assigneeUserIds: [leaving.id], mode: "add" })).status).toBe(200);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${leaving.id}::uuid`;
    await remove([leaving.id, owner.id], [[owner.id]], [ownerName]);
  });

  test("a capability names people and accounts in the language of the reader, as the page does", async () => {
    const mailbox = { shortId: mailboxShortId };
    const program = await addCaller("own", mailbox, { person: { id: owner.id, context: ownerContext() } });
    await share(program, "mailbox");
    const { id, shortId } = await conversationFixture("Language of names");
    const params = { context: program.signIn(), mailboxId, conversationId: id };
    const written = await createConversationComment({ ...params, input: { body: "Counted" } });
    const kept = await keepConversation(params);
    if (!written.ok || !kept.ok) throw new Error("The fixture was refused");

    const { queries, actions } = mailCapabilities;
    for (const [locale, word] of [
      ["en", "via"],
      ["de", "über"],
    ] as const) {
      const name = `Owner ${word} ${program.account!.name}`;
      const context = { ...ownerCapability(), locale };
      const comments = await queries["conversation.comment.list"].run(
        queries["conversation.comment.list"].input.parse({ conversationId: shortId }),
        context,
      );
      if (!comments.ok) throw new Error(comments.error.message);
      expect(comments.data.data.map(({ author }) => author.displayName)).toEqual([name]);
      const comment = await queries["comment.read"].run({ id: comments.data.data[0]!.ref.id }, context);
      expect(comment.ok && comment.data.data.author.displayName).toBe(name);
      const activity = await queries["conversation.activity.list"].run(
        queries["conversation.activity.list"].input.parse({ conversationId: shortId }),
        context,
      );
      if (!activity.ok) throw new Error(activity.error.message);
      expect(new Set(activity.data.data.map(({ actor }) => actor.displayName))).toEqual(new Set([name]));
      const read = await queries["conversation.read"].run(queries["conversation.read"].input.parse({ id: shortId }), context);
      expect(read.ok && read.data.data.keep?.keptBy).toBe(name);
      const again = await actions["conversation.keep"].run({ conversationId: shortId }, context);
      expect(again.ok && again.data.data.keptBy.displayName).toBe(name);
    }
  });

  test("the list of who has access names Code in the language of the reader", async () => {
    const code = await addCaller("code", { shortId: mailboxShortId });
    await share(code, "mailbox");
    const names = async (locale: "en" | "de") => {
      const members = await listMailboxAccessMembers({ ...ownerContext(), locale }, mailboxId);
      if (!members.ok) throw new Error(members.error.message);
      return members.data.map(({ displayName }) => displayName);
    };
    expect(await names("en")).toContainEqual(expect.stringMatching(/^Code of /));
    expect(await names("de")).toContainEqual(expect.stringMatching(/^Code eine[rs] /));
    expect(await names("de")).not.toContainEqual(expect.stringMatching(/^Code of /));
  });

  test("a view asks only for somebody to whom a conversation can be assigned, and does not say why it refuses", async () => {
    const mailbox = { shortId: mailboxShortId };
    const code = await addCaller("code", mailbox);
    await share(code, "mailbox");
    const refused = [code.id, (await addCaller("organization", mailbox)).id, (await addCaller("person", mailbox)).id, crypto.randomUUID()];
    const good = await asOwner<View>("/saved-views", "POST", { name: `Good ${suffix}`, scope: "mailbox", filter: asking(owner.id) });
    const { shortId } = await conversationFixture("Refused");
    const answers = new Set<string>();
    for (const id of refused) {
      const assigned = await asOwner("/conversations/assign", "POST", { conversationIds: [shortId], assigneeUserIds: [id], mode: "add" });
      expect(assigned.status).toBe(400);
      for (const scope of ["private", "mailbox"] as const)
        answers.add(JSON.stringify(await asOwner("/saved-views", "POST", { name: `Bad ${suffix}`, scope, filter: asking(id) })));
      answers.add(
        JSON.stringify(
          await asOwner(`/saved-views/${good.body.id}`, "PATCH", { expectedRevision: good.body.revision, filter: asking(id) }),
        ),
      );
    }
    expect([...answers]).toEqual([expect.stringContaining('"status":400')]);
  });

  test("an answer that names nobody does not call an unknown ID a person", async () => {
    const { shortId } = await conversationFixture("Nobody named");
    const batch = mailCapabilities.actions["conversation.assign.batch"];
    const id = crypto.randomUUID();
    const input = batch.input.parse({ conversationIds: [shortId], assigneeUserIds: [id], mode: "remove" });
    for (const [locale, name] of [
      ["en", "Unknown"],
      ["de", "Unbekannt"],
    ] as const) {
      const run = await batch.run(input, { ...ownerCapability(), locale });
      if (!run.ok) throw new Error(run.error.message);
      expect(run.data.receipt?.slots?.["people"]).toMatchObject({ people: [{ name }] });
      expect(run.data.summary).toContain(`(${name})`);
      expect(JSON.stringify([run.data.receipt, run.data.summary])).not.toContain(id);
    }
  });

  for (const kind of ["agent", "standalone"] as const) {
    test(`${kind}: a person grants and assigns the named account; its token accesses only assigned conversations, within scopes and until revoked`, async () => {
      const name = `Mail ${kind} assignee ${suffix}`;
      const accountId = await insertAccount(name, undefined, kind);
      const token = await tokenFor(accountId, ["mail:write"]);
      const reader = await tokenFor(accountId, ["mail:read"]);
      const assigned = await conversationFixture(`${kind} assigned`);
      const elsewhere = await conversationFixture(`${kind} elsewhere`);
      const base = `/mailboxes/${mailboxShortId}`;
      const path = (id: string) => `${base}/conversations/${id}/collaboration`;
      expect(
        (
          await call("owner-session", `${base}/access`, {
            method: "POST",
            body: {
              principal: { type: "service_account", serviceAccountId: accountId },
              permission: "admin",
              scope: "assigned",
            },
          })
        ).status,
      ).toBe(400);
      const grantResponse = await call("owner-session", `${base}/access`, {
        method: "POST",
        body: {
          principal: { type: "service_account", serviceAccountId: accountId },
          permission: "write",
          scope: "assigned",
        },
      });
      expect(grantResponse.status).toBe(200);
      const entry = (await grantResponse.json()) as { id: string; scope: string };
      expect(entry.scope).toBe("assigned");
      const listedAccess = await call("owner-session", `${base}/access`);
      expect(await listedAccess.json()).toContainEqual(
        expect.objectContaining({
          id: entry.id,
          displayName: name,
          serviceAccountKind: kind,
        }),
      );
      // The grant alone confers no conversation access.
      expect((await call(token, path(assigned.shortId))).status).toBe(404);
      const eligible = await call("owner-session", `${base}/assignable-users?search=${encodeURIComponent(name)}`);
      const principal = {
        id: accountId,
        uid: name,
        displayName: name,
        avatarHash: null,
        type: "service_account" as const,
        serviceAccountKind: kind,
      };
      expect(await eligible.json()).toEqual([expect.objectContaining({ ...principal, scope: "assigned" })]);
      const change = await loadAssignmentReviewChange({
        mailboxId,
        conversationIds: [assigned.shortId],
        assigneeUserIds: [accountId],
        mode: "add",
        actorUserId: owner.id,
      });
      expect(change.requested).toEqual([{ name }]);
      expect(change.granted).toEqual([{ name }]);
      expect(change.addedTotal).toBe(0); // Accounts have no user notification inbox.
      const assign = (mode: "add" | "remove") =>
        call("owner-session", `${base}/conversations/assign`, {
          method: "POST",
          body: {
            conversationIds: [assigned.shortId],
            assigneeUserIds: [accountId],
            mode,
          },
        });
      const assignedResponse = await assign("add");
      expect(assignedResponse.status).toBe(200);
      expect(await assignedResponse.json()).toMatchObject({
        assignees: [principal],
        results: [{ conversationId: assigned.shortId, status: "ok" }],
      });
      const [stored] = await sql<{ user_id: string | null; service_account_id: string }[]>`
        SELECT user_id, service_account_id FROM mail.conversation_assignees WHERE conversation_id = ${assigned.id}::uuid`;
      expect(stored).toEqual({ user_id: null, service_account_id: accountId });
      const stateResponse = await call(token, path(assigned.shortId));
      expect(stateResponse.status).toBe(200);
      const state = (await stateResponse.json()) as { revision: number; assignees: unknown[] };
      expect(state.assignees).toEqual([principal]);
      const preview = await call(token, `${base}/conversations/${assigned.shortId}/preview`);
      expect(preview.status).toBe(200);
      expect(await preview.json()).toMatchObject({ assigneeName: name });
      expect((await call(token, path(elsewhere.shortId))).status).toBe(404);
      expect((await call(token, `${base}/messages/${assigned.messageId}`)).status).toBe(200);
      expect((await call(token, `${base}/messages/${elsewhere.messageId}`)).status).toBe(404);
      for (const expression of [{ type: "assigned_to_me" }, { type: "assignee", userId: accountId }] as const) {
        const search = await call(token, `${base}/search`, { method: "POST", body: { expression, sort: "newest", limit: 20 } });
        expect(search.status).toBe(200);
        expect(await search.json()).toMatchObject({
          items: [expect.objectContaining({ conversationId: assigned.shortId, assigneeUserIds: [accountId] })],
        });
      }
      const focus = await call(token, "/overview/conversations?view=mine&limit=20");
      expect(focus.status).toBe(200);
      expect(await focus.json()).toMatchObject({ items: [expect.objectContaining({ id: assigned.shortId })] });
      expect((await call(token, `${base}/conversations?view=mine`)).status).toBe(200);
      const authenticated = await serviceAccountCredentials.authenticateApiToken(token);
      if (!authenticated) throw new Error("Assignment token did not authenticate");
      const context: CapabilityExecutionContext = withAuthority({
        actor: {
          kind: "service_account",
          serviceAccount: authenticated.serviceAccount,
          delegatedUser: null,
          ...signedInLimit(authenticated.credential),
          credentialId: authenticated.credential.id,
          credentialExpiresAt: authenticated.credential.expiresAt,
        },
        accessSubject: { type: "service_account", serviceAccountId: accountId },
        user: null,
        locale: "en",
        requestId: `mail-assignee-${kind}`,
        origin: "assistant",
        signal: new AbortController().signal,
      });
      const read = mailCapabilities.queries["conversation.read"];
      const readResult = await read.run({ id: assigned.shortId }, context);
      expect(readResult.ok).toBe(true);
      if (readResult.ok) expect(readResult.data.data.collaboration.assignees).toEqual([principal]);
      expect((await read.run({ id: elsewhere.shortId }, context)).ok).toBe(false);
      const access = await getMailboxAccess(context, mailboxId);
      expect(access).toEqual({ scope: "assigned", permission: "write", serviceAccountId: accountId });
      expect(mailboxLiveKeys(mailboxId, access!)).toEqual([`${mailboxId}:${accountId}`, `${mailboxId}:assigned`]);
      const command: StoredCommandAuthorization = {
        id: crypto.randomUUID(),
        kind: "set_flags",
        target: { remoteMessageRefId: assigned.refId },
        mailbox_id: mailboxId,
        actor_kind: "service_account",
        actor_id: accountId,
        initiator_actor_kind: null,
        initiator_actor_id: null,
        access_subject_kind: "service_account",
        access_subject_id: accountId,
        credential_scopes: authenticated.credential.scopes ?? [],
        credential_id: authenticated.credential.id,
        credential_expires_at: authenticated.credential.expiresAt,
      };
      expect(await commandStillAuthorized(command, "write")).toBe(true);
      expect(await commandStillAuthorized({ ...command, target: { remoteMessageRefId: elsewhere.refId } }, "write")).toBe(false);
      const patch = { expectedRevision: state.revision, snoozedUntil: "2099-01-01T12:00:00.000Z" };
      expect((await call(reader, path(assigned.shortId), { method: "PATCH", body: patch })).status).toBe(403);
      expect((await call(token, path(assigned.shortId), { method: "PATCH", body: patch })).status).toBe(200);
      expect((await call(token, path(elsewhere.shortId), { method: "PATCH", body: { ...patch, expectedRevision: 1 } })).status).toBe(404);
      expect(
        (
          await call(token, path(assigned.shortId), {
            method: "PATCH",
            body: { expectedRevision: state.revision + 1, assigneeUserIds: [accountId] },
          })
        ).status,
      ).toBe(403);
      expect((await createTag(token)).status).toBe(403); // Assigned write is never mailbox-wide write.
      expect((await call(await tokenFor(accountId, ["openid"]), path(assigned.shortId))).status).toBe(404);
      expect((await call("owner-session", `${base}/access/${entry.id}`, { method: "PATCH", body: { permission: "read" } })).status).toBe(
        200,
      );
      expect((await call(token, path(assigned.shortId))).status).toBe(200);
      expect(
        (await call(token, path(assigned.shortId), { method: "PATCH", body: { expectedRevision: state.revision + 1, snoozedUntil: null } }))
          .status,
      ).toBe(403);
      expect((await call("owner-session", `${base}/access/${entry.id}`, { method: "PATCH", body: { permission: "write" } })).status).toBe(
        200,
      );
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${accountId}::uuid`;
      expect((await call(token, path(assigned.shortId))).status).not.toBe(200);
      expect(await listLapsedAssignees({ mailboxIds: [mailboxId] })).toContainEqual({ mailbox_id: mailboxId, user_id: accountId });
      expect(await commandStillAuthorized(command, "write")).toBe(false);
      await sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${accountId}::uuid`;
      expect((await assign("remove")).status).toBe(200);
      expect((await call(token, path(assigned.shortId))).status).toBe(404);
      expect(await commandStillAuthorized(command, "write")).toBe(false);
      const beforeRestore = (await (await call("owner-session", path(assigned.shortId))).json()) as { revision: number };
      const restored = await call("owner-session", path(assigned.shortId), {
        method: "PATCH",
        body: {
          expectedRevision: beforeRestore.revision,
          assigneeUserIds: [accountId],
        },
      });
      expect(restored.status).toBe(200);
      expect(await restored.json()).toMatchObject({ assignees: [principal] });
      expect((await call("owner-session", `${base}/access/${entry.id}`, { method: "DELETE" })).status).toBe(200);
      // Without a grant the mailbox answers like an unknown one.
      expect((await call(token, path(assigned.shortId))).status).toBe(404);
      expect((await call(token, path(assigned.shortId), { method: "PATCH", body: patch })).status).toBe(404);
      expect(await commandStillAuthorized(command, "write")).toBe(false);
      const noLongerEligible = await call("owner-session", `${base}/assignable-users?search=${encodeURIComponent(name)}`);
      expect(await noLongerEligible.json()).toEqual([]);
      expect(
        (
          await call("owner-session", `${base}/conversations/assign`, {
            method: "POST",
            body: {
              conversationIds: [elsewhere.shortId],
              assigneeUserIds: [accountId],
              mode: "add",
            },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call("owner-session", `${base}/access`, {
            method: "POST",
            body: {
              principal: { type: "service_account", serviceAccountId: accountId },
              permission: "write",
              scope: "assigned",
            },
          })
        ).status,
      ).toBe(200);
      expect((await call(reader, path(assigned.shortId))).status).toBe(200);
      await sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now()
        WHERE id = ${authenticated.credential.id}::uuid`;
      expect((await call(token, path(assigned.shortId))).status).not.toBe(200);
      expect((await call(reader, path(assigned.shortId))).status).toBe(200);
      expect(await commandStillAuthorized(command, "write")).toBe(false);
      const [currentGrant] = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_assigned_access
        WHERE mailbox_id = ${mailboxId}::uuid AND access_id IN (SELECT id FROM auth.access WHERE service_account_id = ${accountId}::uuid)`;
      expect(
        (
          await call("owner-session", `${base}/access/${currentGrant!.access_id}`, {
            method: "PATCH",
            body: { permission: "write", scope: "mailbox" },
          })
        ).status,
      ).toBe(200);
      const self = await call(reader, `${base}/assignable-users?self=true&limit=1`);
      expect(self.status).toBe(200);
      expect(await self.json()).toEqual([expect.objectContaining(principal)]);
    });
  }

  test("a stored command of a person's own account runs only while that person may sign in and manages the mailbox", async () => {
    const account = await serviceAccounts.createOwnOfPerson({ name: `Own ${suffix}`, userId: owner.id, createdBy: owner.id });
    if (!account.ok) throw new Error(account.error.message);
    accountIds.push(account.data.id);
    const granted = await createAccess({
      principal: { type: "service_account", serviceAccountId: account.data.id },
      permission: "write",
      resourceAccess: { own: sql`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`, inherited: null },
      requestedBy: { type: "user", userId: owner.id },
    });
    if (!granted.ok) throw new Error(granted.error.message);
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${granted.data.id}::uuid)`;
    const token = await tokenFor(account.data.id, null);
    const authenticated = await serviceAccountCredentials.authenticateApiToken(token);
    if (!authenticated) throw new Error("The key did not authenticate");
    const command: StoredCommandAuthorization = {
      id: crypto.randomUUID(),
      kind: "send",
      target: { draftId: crypto.randomUUID() },
      mailbox_id: mailboxId,
      actor_kind: "service_account",
      actor_id: account.data.id,
      initiator_actor_kind: null,
      initiator_actor_id: null,
      access_subject_kind: "service_account",
      access_subject_id: account.data.id,
      credential_scopes: authenticated.credential.scopes ?? [],
      credential_id: authenticated.credential.id,
      credential_expires_at: authenticated.credential.expiresAt,
    };
    const setOwner = (set: SQLQuery) => sql`UPDATE auth.users SET ${set} WHERE id = ${owner.id}::uuid`;
    const setLevel = (permission: "write" | "admin") => sql`UPDATE auth.access SET permission = ${permission}
    WHERE user_id = ${owner.id}::uuid AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
    const category = (enabled: boolean) => settings.set("user.category.login.enabled", enabled);
    const changes: Record<string, [end: () => PromiseLike<unknown>, back: () => PromiseLike<unknown>]> = {
      locked: [() => setOwner(sql`status = 'locked'`), () => setOwner(sql`status = 'active'`)],
      expired: [() => setOwner(sql`account_expires = '2020-01-01T00:00:00Z'`), () => setOwner(sql`account_expires = NULL`)],
      "of a kind that is disabled": [() => category(false), () => category(true)],
      "without Manage": [() => setLevel("write"), () => setLevel("admin")],
    };
    expect(await commandStillAuthorized(command, "write")).toBe(true);
    // The account may write here, so a key without a limit does not make it a manager.
    expect(await commandStillAuthorized(command, "admin")).toBe(false);
    for (const [name, [end, back]] of Object.entries(changes)) {
      try {
        await end();
        expect(await commandStillAuthorized(command, "write"), name).toBe(false);
      } finally {
        await back();
      }
      expect(await commandStillAuthorized(command, "write"), name).toBe(true);
    }
  });

  test("grants decide who can be assigned, and a personal API key never is", async () => {
    const matching = await insertAccount(`Matching bound ${suffix}`, mailboxId);
    const foreign = await insertAccount(`Other bound ${suffix}`, crypto.randomUUID());
    const personal = await serviceAccountCredentials.createUserApiToken({
      user: owner,
      browserSignIn: await createTestBrowserSignIn(owner.id),
      name: `Personal assignee ${suffix}`,
    });
    if (!personal.ok) throw new Error(personal.error.message);
    const personalId = personal.data.credential.serviceAccountId;
    const withoutGrant = await insertAccount(`Without grant ${suffix}`, mailboxId);
    for (const id of [matching, foreign, personalId]) await grant(id, "write");
    const response = await call("owner-session", `/mailboxes/${mailboxShortId}/assignable-users?limit=200`);
    const eligible = (await response.json()) as Array<{ id: string; serviceAccountKind?: string }>;
    for (const id of [matching, foreign])
      expect(eligible).toContainEqual(expect.objectContaining({ id, serviceAccountKind: "resource_bound" }));
    expect(eligible.some((principal) => principal.id === withoutGrant || principal.id === personalId)).toBe(false);
    const conversation = await conversationFixture("bound eligibility");
    for (const id of [withoutGrant, personalId])
      expect(
        (
          await call("owner-session", `/mailboxes/${mailboxShortId}/conversations/assign`, {
            method: "POST",
            body: { conversationIds: [conversation.shortId], assigneeUserIds: [id], mode: "replace" },
          })
        ).status,
      ).toBe(400);
  });
});
