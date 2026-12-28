import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { accounts, serviceAccounts } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess, revokeMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import {
  createConversationComment,
  deleteConversationComment,
  getConversationCollaboration,
  listActivity,
  listAssignableUsers,
  listConversationComments,
  updateConversationComment,
} from "./collaboration";
import type { ConnectorEnvelope } from "./connectors";
import { updateConversationCollaboration } from "./conversation-assignments";
import { getConversationSummary, updateConversationSummary } from "./conversation-summary";
import { createMailbox } from "./mailboxes";
import { hydrateMessageFromSource } from "./message-hydration";
import { getConversationViewCounts, listConversations } from "./messages";
import { getMailboxOperations } from "./operations";
import { ingestEnvelope } from "./sync-runtime";

const suite = suiteFor("database", "nats");

const contextFor = (user: { id: string; uid: string; displayName: string }): MailRequestContext => ({
  actor: {
    kind: "user",
    user: {
      id: user.id,
      uid: user.uid,
      provider: "local",
      profile: "user",
      displayName: user.displayName,
      givenName: user.displayName,
      sn: "Test",
      mail: `${user.uid}@example.com`,
      roles: ["user"],
      memberofGroupIds: [],
      memberofGroups: [],
    } as never,
  },
  accessSubject: { type: "user", userId: user.id },
  requestId: `mail-collaboration-${user.uid}`,
});

suite("mail collaboration backend", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const accessIds: string[] = [];
  let mailboxId = "";
  let conversationId = "";
  let conversationShortId = "";
  let messageId = "";
  let remoteResourceId = "";
  let folderId = "";
  let readerAccessId = "";
  let owner: { id: string; uid: string; displayName: string };
  let writer: { id: string; uid: string; displayName: string };
  let reader: { id: string; uid: string; displayName: string };
  let outsider: { id: string; uid: string; displayName: string };
  let ownerContext: MailRequestContext;
  let writerContext: MailRequestContext;
  let readerContext: MailRequestContext;
  let outsiderContext: MailRequestContext;

  beforeAll(async () => {
    const createUser = async (role: string) => {
      const uid = `mail-collab-${role}-${suffix}`;
      const displayName = `${role[0]!.toUpperCase()}${role.slice(1)} Collaboration Test`;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name, admin)
        VALUES (${uid}, 'local', 'user', ${displayName}, false)
        RETURNING id
      `;
      if (!row) throw new Error(`Failed to create ${role} user`);
      userIds.push(row.id);
      return { id: row.id, uid, displayName };
    };
    owner = await createUser("owner");
    writer = await createUser("writer");
    reader = await createUser("reader");
    outsider = await createUser("outsider");
    ownerContext = contextFor(owner);
    writerContext = contextFor(writer);
    readerContext = contextFor(reader);
    outsiderContext = contextFor(outsider);

    const mailbox = await createMailbox(ownerContext, {
      name: `Collaboration ${suffix}`,
      description: "Disposable collaboration fixture",
    });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const writerAccess = await grantMailboxAccess({
      context: ownerContext,
      mailboxId,
      principal: { type: "user", userId: writer.id },
      permission: "write",
    });
    if (!writerAccess.ok) throw new Error(writerAccess.error.message);
    accessIds.push(writerAccess.data.id);
    const readerAccess = await grantMailboxAccess({
      context: ownerContext,
      mailboxId,
      principal: { type: "user", userId: reader.id },
      permission: "read",
    });
    if (!readerAccess.ok) throw new Error(readerAccess.error.message);
    readerAccessId = readerAccess.data.id;
    accessIds.push(readerAccessId);

    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"a".repeat(64)}, 'active')
      RETURNING id
    `;
    remoteResourceId = resource!.id;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${remoteResourceId}::uuid, 'collaboration-inbox', 'Inbox', 'inbox', 'current')
      RETURNING id
    `;
    folderId = folder!.id;
    const initialDate = new Date(Date.now() - 60 * 60_000);
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id,
        mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status, plain_text
      ) VALUES (${newShortId()},
        ${mailboxId}::uuid, ${`<collaboration-${suffix}@example.com>`}, 'Collaboration fixture', 'collaboration fixture',
        ${initialDate}, 128, ${"b".repeat(64)}, 'complete', 'Initial collaboration message'
      )
      RETURNING id
    `;
    messageId = message!.id;
    await sql`
      INSERT INTO mail.message_addresses (message_id, role, position, display_name, email, normalized_email)
      VALUES
        (${messageId}::uuid, 'from', 0, 'Customer', 'customer@example.com', 'customer@example.com'),
        (${messageId}::uuid, 'to', 0, 'Support', 'support@example.com', 'support@example.com')
    `;
    const [remoteRef] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${folderId}::uuid, ${messageId}::uuid, 1, 1)
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords)
      VALUES (${remoteRef!.id}::uuid, ${folderId}::uuid, ${messageId}::uuid, ARRAY[]::text[], ARRAY[]::text[])
    `;
    const [conversation] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.conversations (short_id,
        mailbox_id, subject, participant_summary, latest_inbound_at, latest_message_at
      ) VALUES (${newShortId()}, ${mailboxId}::uuid, 'Collaboration fixture', 'customer@example.com', ${initialDate}, ${initialDate})
      RETURNING id, short_id
    `;
    conversationId = conversation!.id;
    conversationShortId = conversation!.short_id;
    await sql`
      INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversationId}::uuid, ${messageId}::uuid, ${initialDate.getTime()}, 'headers')
    `;
  });

  afterAll(async () => {
    if (mailboxId) {
      const mailboxAccess = await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid
      `;
      accessIds.push(...mailboxAccess.map((row) => row.access_id));
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
    const uniqueAccessIds = [...new Set(accessIds)];
    if (uniqueAccessIds.length > 0) {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${uniqueAccessIds}::jsonb))`;
    }
    if (userIds.length > 0) {
      await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
    }
  });

  test("enforces permissions, revisions, comment history, views, and access revocation", async () => {
    const users = await listAssignableUsers({ context: readerContext, mailboxId, limit: 20 });
    expect(users.ok).toBe(true);
    if (!users.ok) return;
    expect(users.data.map((user) => user.id)).toContain(owner.id);
    expect(users.data.map((user) => user.id)).toContain(writer.id);
    expect(users.data.map((user) => user.id)).not.toContain(reader.id);
    expect(users.data.map((user) => user.id)).not.toContain(outsider.id);
    const deniedState = await updateConversationCollaboration({
      locale: "en",
      context: readerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 1, completion: "done" },
    });
    expect(deniedState.ok).toBe(false);
    if (!deniedState.ok) expect(deniedState.error.status).toBe(403);

    const invalidAssignee = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 1, assigneeUserIds: [reader.id] },
    });
    expect(invalidAssignee.ok).toBe(false);
    const [before] = await sql<{ seq: string }[]>`SELECT COALESCE(MAX(seq), 0)::text AS seq FROM events.outbox`;
    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    const waiting = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: {
        expectedRevision: 1,
        assigneeUserIds: [writer.id],
        snoozedUntil: future,
      },
    });
    expect(waiting.ok).toBe(true);
    if (!waiting.ok) return;
    expect(waiting.data).toMatchObject({ workStatus: "needs_action", revision: 2 });
    expect(waiting.data.assignees[0]?.id).toBe(writer.id);
    // The change wrote its live update under the mailbox, naming the conversation by its public ID.
    const updates = await sql<{ payload: { d: { conversationId: string | null } } }[]>`
      SELECT payload FROM events.outbox WHERE app_id = 'mail' AND ordering_key = ${mailboxId} AND seq > ${before!.seq}::bigint
    `;
    expect(updates.map((row) => row.payload.d)).toContainEqual({ conversationId: conversationShortId });

    const stale = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 1, completion: "open" },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.status).toBe(409);
    const snoozedCounts = await getConversationViewCounts({ context: writerContext, mailboxId });
    expect(snoozedCounts.ok && snoozedCounts.data.snoozed).toBe(1);
    expect(snoozedCounts.ok && snoozedCounts.data.waiting).toBe(0);

    const unsnoozed = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 2, snoozedUntil: null },
    });
    expect(unsnoozed.ok).toBe(true);
    if (!unsnoozed.ok) return;
    const waitingCounts = await getConversationViewCounts({ context: writerContext, mailboxId });
    expect(waitingCounts.ok && waitingCounts.data.mine).toBe(1);
    expect(waitingCounts.ok && waitingCounts.data.needs_action).toBe(1);

    const secretBody = `Internal secret ${suffix}`;
    const comment = await createConversationComment({
      context: readerContext,
      mailboxId,
      conversationId,
      input: { body: secretBody, referencedMessageId: messageId },
    });
    expect(comment.ok).toBe(true);
    if (!comment.ok) return;
    expect(comment.data).toMatchObject({ canEdit: true, canDelete: true });
    const forbiddenEdit = await updateConversationComment({
      context: writerContext,
      mailboxId,
      conversationId,
      commentId: comment.data.id,
      input: { expectedRevision: 1, body: "Writer overwrite" },
    });
    expect(forbiddenEdit.ok).toBe(false);
    if (!forbiddenEdit.ok) expect(forbiddenEdit.error.status).toBe(403);
    const edited = await updateConversationComment({
      context: readerContext,
      mailboxId,
      conversationId,
      commentId: comment.data.id,
      input: { expectedRevision: 1, body: "Edited internal context" },
    });
    expect(edited.ok && edited.data.revision).toBe(2);
    const forbiddenAdminDelete = await deleteConversationComment({
      context: ownerContext,
      mailboxId,
      conversationId,
      commentId: comment.data.id,
      input: { expectedRevision: 2 },
    });
    expect(forbiddenAdminDelete.ok).toBe(false);
    if (!forbiddenAdminDelete.ok) expect(forbiddenAdminDelete.error.status).toBe(403);
    const deleted = await deleteConversationComment({
      context: readerContext,
      mailboxId,
      conversationId,
      commentId: comment.data.id,
      input: { expectedRevision: 2 },
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.data).toMatchObject({ body: null, revision: 3 });
    const comments = await listConversationComments({ context: readerContext, mailboxId, conversationId, limit: 10 });
    expect(comments.ok && comments.data.items).toHaveLength(1);
    if (comments.ok) expect(comments.data.items[0]).toMatchObject({ id: comment.data.id, body: null, revision: 3 });

    const expired = await createConversationComment({
      context: readerContext,
      mailboxId,
      conversationId,
      input: { body: "Expired internal context" },
    });
    expect(expired.ok).toBe(true);
    if (!expired.ok) return;
    await sql`
      UPDATE mail.conversation_comments
      SET created_at = now() - interval '11 minutes'
      WHERE id = ${expired.data.id}::uuid
    `;
    const expiredEdit = await updateConversationComment({
      context: readerContext,
      mailboxId,
      conversationId,
      commentId: expired.data.id,
      input: { expectedRevision: 1, body: "Too late" },
    });
    const expiredDelete = await deleteConversationComment({
      context: readerContext,
      mailboxId,
      conversationId,
      commentId: expired.data.id,
      input: { expectedRevision: 1 },
    });
    expect(expiredEdit.ok).toBe(false);
    expect(expiredDelete.ok).toBe(false);
    if (!expiredEdit.ok) expect(expiredEdit.error.message).toContain("within 10 minutes");
    if (!expiredDelete.ok) expect(expiredDelete.error.message).toContain("within 10 minutes");
    const versions = await sql<{ revision: number; deleted: boolean }[]>`
      SELECT revision::int, deleted
      FROM mail.conversation_comment_versions
      WHERE comment_id = ${comment.data.id}::uuid
      ORDER BY revision
    `;
    expect(versions).toEqual([
      { revision: 1, deleted: false },
      { revision: 2, deleted: false },
      { revision: 3, deleted: true },
    ]);
    const activityMetadata = await sql<{ metadata: string }[]>`
      SELECT metadata::text
      FROM mail.activity_events
      WHERE conversation_id = ${conversationId}::uuid AND target_type = 'comment'
    `;
    expect(activityMetadata.map((row) => row.metadata).join(" ")).not.toContain(secretBody);
    expect(activityMetadata.map((row) => row.metadata).join(" ")).not.toContain("Edited internal context");
    const publicActivity = await listActivity({ context: readerContext, mailboxId, conversationId, limit: 30 });
    expect(publicActivity.ok).toBe(true);
    if (!publicActivity.ok) return;
    const commentCreated = publicActivity.data.items.find(
      (item) => item.action === "conversation.comment_created" && item.metadata.referencedMessageId,
    );
    expect(commentCreated?.conversationId).toBe(conversationShortId);
    expect(commentCreated?.targetId).toMatch(/^[A-Za-z0-9]{6}$/);
    expect(commentCreated?.targetId).not.toBe(comment.data.id);
    expect(commentCreated?.metadata.referencedMessageId).toMatch(/^[A-Za-z0-9]{6}$/);
    expect(JSON.stringify(commentCreated)).not.toContain(messageId);
    const firstActivityPage = await listActivity({ context: readerContext, mailboxId, conversationId, limit: 2 });
    expect(firstActivityPage.ok && firstActivityPage.data.items).toHaveLength(2);
    expect(firstActivityPage.ok && firstActivityPage.data.nextCursor).not.toBeNull();
    if (!firstActivityPage.ok || !firstActivityPage.data.nextCursor) return;
    const secondActivityPage = await listActivity({
      context: readerContext,
      mailboxId,
      conversationId,
      limit: 2,
      cursor: firstActivityPage.data.nextCursor,
    });
    expect(secondActivityPage.ok).toBe(true);
    if (secondActivityPage.ok) {
      expect(secondActivityPage.data.items[0]?.id).not.toBe(firstActivityPage.data.items[0]?.id);
    }

    const completed = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 3, completion: "done" },
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;
    expect(completed.data).toMatchObject({ workStatus: "done", snoozedUntil: null, revision: 4 });

    const manuallyReopened = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 4, completion: "open" },
    });
    expect(manuallyReopened.ok && manuallyReopened.data).toMatchObject({
      workStatus: "needs_action",
      snoozedUntil: null,
      revision: 5,
    });
    const completedAgain = await updateConversationCollaboration({
      locale: "en",
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedRevision: 5, completion: "done" },
    });
    expect(completedAgain.ok && completedAgain.data).toMatchObject({ workStatus: "done", revision: 6 });

    const inbound: ConnectorEnvelope = {
      remoteRef: { kind: "imap", folderStableKey: folderId, uidValidity: "1", uid: "2", modseq: null },
      providerMessageId: null,
      providerThreadId: null,
      messageId: `<collaboration-reply-${suffix}@example.com>`,
      inReplyTo: `<collaboration-${suffix}@example.com>`,
      references: [`<collaboration-${suffix}@example.com>`],
      subject: "Re: Collaboration fixture",
      sentAt: new Date(),
      internalDate: new Date(),
      sizeBytes: 128,
      flags: [],
      labels: [],
      addresses: {
        from: [{ name: "Customer", address: "customer@example.com" }],
        replyTo: [],
        to: [{ name: "Support", address: "support@example.com" }],
        cc: [],
        bcc: [],
      },
      mimeStructure: {},
    };
    const inboundMessageId = await ingestEnvelope({ db: sql, mailboxId, remoteResourceId, folderId, message: inbound });
    const pendingHydration = await getConversationCollaboration({ context: writerContext, mailboxId, conversationId });
    expect(pendingHydration.ok && pendingHydration.data).toMatchObject({
      workStatus: "done",
      snoozedUntil: null,
      revision: 6,
    });
    await hydrateMessageFromSource({
      messageId: inboundMessageId,
      source: Readable.from([
        Buffer.from(
          [
            `Message-ID: ${inbound.messageId}`,
            `In-Reply-To: ${inbound.inReplyTo}`,
            "From: Customer <customer@example.com>",
            "To: Support <support@example.com>",
            `Subject: ${inbound.subject}`,
            "Content-Type: text/plain; charset=utf-8",
            "",
            "A verified inbound reply",
          ].join("\r\n"),
        ),
      ]),
    });
    const reopened = await getConversationCollaboration({ context: writerContext, mailboxId, conversationId });
    expect(reopened.ok && reopened.data).toMatchObject({ workStatus: "needs_action", snoozedUntil: null, revision: 7 });
    const reopenActivity = await listActivity({ context: writerContext, mailboxId, conversationId, limit: 20 });
    expect(reopenActivity.ok && reopenActivity.data.items.some((event) => event.action === "conversation.work_state_changed")).toBe(true);
    const mine = await listConversations({ context: writerContext, mailboxId, view: "mine" });
    expect(mine.ok && mine.data.items.map((item) => item.id)).toContain(conversationId);
    const needsAction = await listConversations({ context: writerContext, mailboxId, view: "needs_action" });
    expect(needsAction.ok && needsAction.data.items.map((item) => item.id)).toContain(conversationId);

    const revoked = await revokeMailboxAccess({ context: ownerContext, mailboxId, accessId: readerAccessId });
    expect(revoked.ok).toBe(true);
    const revokedRead = await listConversationComments({ context: readerContext, mailboxId, conversationId });
    expect(revokedRead.ok).toBe(false);
    const outsiderRead = await listActivity({ context: outsiderContext, mailboxId });
    expect(outsiderRead.ok).toBe(false);
  }, 30_000);

  test("a person and their API keys edit and delete each other's comments, another person's key does not", async () => {
    const keyOf = async (user: typeof owner): Promise<MailRequestContext> => {
      const account = await serviceAccounts.createUserDelegated({ name: `${user.displayName} key`, delegatedUserId: user.id });
      const delegatedUser = await accounts.users.get({ id: user.id });
      if (!account.ok || !delegatedUser) throw new Error("Missing personal key fixture");
      return {
        actor: {
          kind: "service_account",
          serviceAccount: account.data,
          delegatedUser,
          scopes: [],
          unscoped: true,
          credentialId: account.data.id,
        },
        accessSubject: { type: "user", userId: user.id },
        requestId: `mail-comment-${account.data.id}`,
      };
    };
    const [first, second, stranger] = [await keyOf(owner), await keyOf(owner), await keyOf(outsider)];
    const access = await grantMailboxAccess({
      context: ownerContext,
      mailboxId,
      principal: { type: "user", userId: outsider.id },
      permission: "write",
    });
    if (!access.ok) throw new Error(access.error.message);
    accessIds.push(access.data.id);
    try {
      const target = { mailboxId, conversationId };
      const created = await createConversationComment({ ...target, context: first, input: { body: "Called back" } });
      if (!created.ok) throw new Error(created.error.message);
      const comment = { ...target, commentId: created.data.id };
      const canEdit = async (context: MailRequestContext) => {
        const listed = await listConversationComments({ ...target, context, order: "newest" });
        return listed.ok ? listed.data.items.find((item) => item.id === created.data.id)?.canEdit : null;
      };
      if (first.actor.kind !== "service_account") throw new Error("Missing key");
      await serviceAccounts.setStatus({ id: first.actor.serviceAccount.id, status: "disabled" });
      expect([await canEdit(second), await canEdit(stranger), await canEdit(ownerContext)]).toEqual([true, false, true]);
      const edit = (context: MailRequestContext, body = "Called back twice", expectedRevision = 1) =>
        updateConversationComment({ ...comment, context, input: { body, expectedRevision } });
      expect(await edit(stranger)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await edit(second)).toMatchObject({ ok: true, data: { body: "Called back twice", canEdit: true } });
      expect(await edit(ownerContext, "Called back three times", 2)).toMatchObject({ ok: true, data: { canEdit: true } });
      // Whose a comment is gives no right to the mailbox.
      const setAccess = (permission: "read" | "admin") => sql`UPDATE auth.access SET permission = ${permission}::auth.permission_level
        WHERE user_id = ${owner.id}::uuid AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
      await setAccess("read");
      for (const context of [second, ownerContext]) expect((await edit(context, "Without access", 3)).ok).toBe(false);
      await setAccess("admin");
      // The history names who acted, the comment still the key that wrote it.
      const editors = await sql<{ editor_id: string }[]>`SELECT editor_id FROM mail.conversation_comment_versions
        WHERE comment_id = ${created.data.id}::uuid ORDER BY revision`;
      expect(editors.map((row) => row.editor_id)).toEqual(
        [first, second, ownerContext].map(({ actor }) => (actor.kind === "service_account" ? actor.serviceAccount.id : actor.user.id)),
      );
      expect(await deleteConversationComment({ ...comment, context: second, input: { expectedRevision: 3 } })).toMatchObject({ ok: true });
    } finally {
      await revokeMailboxAccess({ context: ownerContext, mailboxId, accessId: access.data.id });
    }
  });

  test("keeps editable summaries on an independent optimistic revision", async () => {
    const initial = await getConversationSummary({ context: writerContext, mailboxId, conversationId });
    expect(initial.ok && initial.data).toMatchObject({ summary: null, summaryRevision: 1 });

    const denied = await updateConversationSummary({
      context: readerContext,
      mailboxId,
      conversationId,
      input: { expectedSummaryRevision: 1, summary: "Reader edit" },
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.status).toBe(403);

    const updated = await updateConversationSummary({
      context: writerContext,
      mailboxId,
      conversationId,
      input: { expectedSummaryRevision: 1, summary: "Current customer context" },
    });
    expect(updated.ok && updated.data).toMatchObject({ summary: "Current customer context", summaryRevision: 2 });

    const stale = await updateConversationSummary({
      context: ownerContext,
      mailboxId,
      conversationId,
      input: { expectedSummaryRevision: 1, summary: "Stale replacement" },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.status).toBe(409);
  });
  for (const order of ["oldest", "newest"] as const) {
    test(`pages microsecond comment timestamps in ${order} order`, async () => {
      const [conversation] = await sql<{ id: string }[]>`
        INSERT INTO mail.conversations (short_id, mailbox_id, latest_message_at)
        VALUES (${newShortId()}, ${mailboxId}::uuid, now()) RETURNING id
      `;
      const id = conversation!.id;
      try {
        const expected: string[] = [];
        for (const micros of [100, 200, 200, 300, 400]) {
          const [comment] = await sql<{ id: string }[]>`
            INSERT INTO mail.conversation_comments (short_id, conversation_id, author_kind, author_id, body_markdown, created_at)
            VALUES (${newShortId()}, ${id}::uuid, 'user', ${owner.id}::uuid, 'Precision test',
              ${`2026-01-01T00:00:00.000${micros}Z`}::timestamptz) RETURNING id
          `;
          expected.push(comment!.id);
        }
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < expected.length; page++) {
          const result = await listConversationComments({ context: ownerContext, mailboxId, conversationId: id, order, limit: 2, cursor });
          if (!result.ok) throw new Error(result.error.message);
          seen.push(...result.data.items.map((item) => item.id));
          expect(result.data.items.every((item) => item.createdAt === "2026-01-01T00:00:00.000Z")).toBe(true);
          cursor = result.data.nextCursor ?? undefined;
          if (!cursor) break;
        }
        expect(cursor).toBeUndefined();
        expect(seen.sort()).toEqual(expected.sort());
        expect(new Set(seen).size).toBe(expected.length);
        const legacy = Buffer.from(
          JSON.stringify({
            version: 1,
            date: order === "oldest" ? "2025-01-01T00:00:00.000Z" : "2027-01-01T00:00:00.000Z",
            id: crypto.randomUUID(),
          }),
        ).toString("base64url");
        const result = await listConversationComments({
          context: ownerContext,
          mailboxId,
          conversationId: id,
          order,
          limit: 2,
          cursor: legacy,
        });
        expect(result.ok && result.data.items.length).toBe(2);
      } finally {
        await sql`DELETE FROM mail.conversations WHERE id = ${id}::uuid`;
      }
    });
  }

  test("pages microsecond conversation activity and operator attention timestamps", async () => {
    const conversationIds: string[] = [];
    const messageIds: string[] = [];
    const commandIds: string[] = [];
    try {
      for (const [index, micros] of [100, 200, 200, 300, 400].entries()) {
        const at = `2026-01-01T00:00:00.000${micros}Z`;
        const [conversation] = await sql<{ id: string }[]>`
          INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at, updated_at)
          VALUES (${newShortId()}, ${mailboxId}::uuid, 'Cursor test', '2026-01-01T00:00:00Z', ${at}::timestamptz) RETURNING id
        `;
        conversationIds.push(conversation!.id);
        const [message] = await sql<{ id: string }[]>`
          INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status)
          VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<cursor-${crypto.randomUUID()}@example.com>`},
            '2026-01-01T00:00:00Z', 1, ${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0")}, 'complete') RETURNING id
        `;
        messageIds.push(message!.id);
        const [remoteRef] = await sql<{ id: string }[]>`
          INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
          VALUES (${folderId}::uuid, ${message!.id}::uuid, 1, ${1000 + index}) RETURNING id
        `;
        await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords)
          VALUES (${remoteRef!.id}::uuid, ${folderId}::uuid, ${message!.id}::uuid, ARRAY[]::text[], ARRAY[]::text[])`;
        await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
          VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 1, 'manual')`;
        const [command] = await sql<{ id: string }[]>`
          INSERT INTO mail.commands (mailbox_id, kind, state, actor_kind, actor_id, access_subject_kind, access_subject_id,
            idempotency_key, request_hash, target, payload, updated_at)
          VALUES (${mailboxId}::uuid, 'sync_mailbox', 'failed', 'user', ${owner.id}::uuid, 'user', ${owner.id}::uuid,
            ${crypto.randomUUID()}, ${"a".repeat(64)}, '{}'::jsonb, '{}'::jsonb, ${at}::timestamptz) RETURNING id
        `;
        commandIds.push(command!.id);
      }
      for (const listing of ["activity", "attention"] as const) {
        const expected = listing === "activity" ? conversationIds : commandIds;
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 20; page++) {
          if (listing === "activity") {
            const result = await listConversations({ context: ownerContext, mailboxId, view: "recently_active", limit: 2, cursor });
            if (!result.ok) throw new Error(result.error.message);
            seen.push(...result.data.items.filter((item) => expected.includes(item.id)).map((item) => item.id));
            expect(
              result.data.items.filter((item) => expected.includes(item.id)).every((item) => item.updatedAt === "2026-01-01T00:00:00.000Z"),
            ).toBe(true);
            cursor = result.data.nextCursor ?? undefined;
          } else {
            const result = await getMailboxOperations(ownerContext, mailboxId, { attentionLimit: 2, attentionCursor: cursor });
            if (!result.ok) throw new Error(result.error.message);
            seen.push(...result.data.attentionCommands.filter((item) => expected.includes(item.id)).map((item) => item.id));
            expect(
              result.data.attentionCommands
                .filter((item) => expected.includes(item.id))
                .every((item) => item.updatedAt === "2026-01-01T00:00:00.000Z"),
            ).toBe(true);
            cursor = result.data.nextAttentionCursor ?? undefined;
          }
          if (!cursor) break;
        }
        expect(cursor).toBeUndefined();
        expect(seen.sort()).toEqual([...expected].sort());
        expect(new Set(seen).size).toBe(expected.length);
      }
      const legacy = Buffer.from(JSON.stringify({ version: 1, updatedAt: "2027-01-01T00:00:00.000Z", id: crypto.randomUUID() })).toString(
        "base64url",
      );
      const result = await getMailboxOperations(ownerContext, mailboxId, { attentionLimit: 2, attentionCursor: legacy });
      expect(result.ok && result.data.attentionCommands.length).toBe(2);
    } finally {
      for (const id of commandIds) await sql`DELETE FROM mail.commands WHERE id = ${id}::uuid`;
      for (const id of conversationIds) await sql`DELETE FROM mail.conversations WHERE id = ${id}::uuid`;
      for (const id of messageIds) await sql`DELETE FROM mail.message_contents WHERE id = ${id}::uuid`;
    }
  });
});
