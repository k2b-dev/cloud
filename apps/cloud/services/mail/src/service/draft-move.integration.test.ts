import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { Result } from "@k2b/stdlib";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import { projectActivityItems } from "./activity-public";
import type { MailRequestContext } from "./auth";
import { readDraftDocument } from "./draft-documents";
import { acquireDraftLease } from "./draft-leases";
import { getDraft, listDraftRecoveryCopies, moveDraft, restoreDraftRecoveryCopy, updateDraft } from "./drafts";
import { createMailbox } from "./mailboxes";
import { createPolicy, deletePolicy } from "./security";
import { listWritableSenderIdentities } from "./sender-identities";

const suite = suiteFor("database", "nats");
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

suite("Mail draft move between mailboxes", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const users: string[] = [];
  const mailboxes: string[] = [];
  const blobs: string[] = [];
  let owner: MailRequestContext;
  let admin: MailRequestContext;
  let writerOfA: MailRequestContext;
  let assignedInB: MailRequestContext;
  let other: MailRequestContext;
  let source: string;
  let target: string;
  let sourceSender: { id: string; short_id: string };
  let targetSender: { id: string; short_id: string };
  let unverifiedTargetSender: { id: string; short_id: string };
  let sourceSignature: string;
  let targetSignature: string;

  const user = async (label: string, isAdmin = false): Promise<MailRequestContext> => {
    const uid = `mail-move-${label}-${suffix}`;
    const [created] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, admin)
      VALUES (${uid}, 'local', 'user', ${label}, ${`${uid}@example.test`}, ${isAdmin}) RETURNING id
    `;
    if (!created) throw new Error("Missing test user");
    users.push(created.id);
    return {
      actor: {
        kind: "user",
        user: {
          id: created.id,
          uid,
          provider: "local",
          profile: "user",
          roles: isAdmin ? ["user", "admin"] : ["user"],
          displayName: label,
          givenname: label,
          sn: "Test",
          mail: `${uid}@example.test`,
          avatarHash: null,
          accountExpires: null,
          lastLoginLocal: null,
          ipa: null,
          memberofGroup: [],
          memberofGroupIds: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId: created.id },
    };
  };
  const sender = async (box: string, status = "verified") => {
    const [created] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, automation_policy, status)
      VALUES (${newShortId()}, ${box}::uuid, ${`Sender ${status}`}, 'Sender', ${`sender-${newShortId()}@example.test`}, 'disabled', ${status})
      RETURNING id, short_id
    `;
    if (!created) throw new Error("Missing test sender");
    return created;
  };
  const signature = async (box: string, body: string) => {
    const [created] = await sql<{ id: string }[]>`
      INSERT INTO mail.compose_templates (
        short_id, mailbox_id, kind, scope, name, normalized_name, shortcut, body_template, created_by_actor_kind, created_by_actor_id
      ) VALUES (
        ${newShortId()}, ${box}::uuid, 'signature', 'mailbox', ${`Signature ${newShortId()}`}, ${`signature ${newShortId()}`},
        ${`sig_${newShortId().toLowerCase()}`}, ${body}, 'user', ${users[0]}::uuid
      ) RETURNING id
    `;
    if (!created) throw new Error("Missing test signature");
    return created.id;
  };
  const draft = async (options: { mode?: "lock" | "shared"; state?: string } = {}) => {
    const [created] = await sql<{ id: string }[]>`
      INSERT INTO mail.drafts (
        short_id, mailbox_id, sender_identity_id, signature_template_id, author_kind, author_id,
        last_editor_kind, last_editor_id, to_addresses, cc_addresses, bcc_addresses, subject, body_markdown, edit_mode, state
      ) VALUES (
        ${newShortId()}, ${source}::uuid, ${sourceSender.id}::uuid, ${sourceSignature}::uuid, 'user', ${users[0]}::uuid,
        'user', ${users[0]}::uuid, ${[{ address: "to@example.test", name: "To" }]}::jsonb, '[]'::jsonb, '[]'::jsonb,
        'Moving subject', 'Moving body', ${options.mode ?? "lock"}, ${options.state ?? "draft"}
      ) RETURNING id
    `;
    if (!created) throw new Error("Missing test draft");
    return created.id;
  };
  const attach = async (draftId: string, copiedFrom: string | null = null) => {
    const bytes = Buffer.from(`attachment ${newShortId()}`);
    const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const [blob] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_part_blobs (content_hash, byte_length, chunk_size, chunk_count, complete, completed_at)
      VALUES (${hash}, ${bytes.byteLength}, 1048576, 1, true, now()) RETURNING id`;
    blobs.push(blob!.id);
    await sql`INSERT INTO mail.message_part_chunks (blob_id, position, bytes) VALUES (${blob!.id}::uuid, 0, ${bytes})`;
    await sql`INSERT INTO mail.draft_attachments
      (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position, copied_source_message_id)
      VALUES (${newShortId()}, ${draftId}::uuid, ${blob!.id}::uuid, 'plan.pdf', 'application/pdf', ${bytes.byteLength}, ${hash}, 0,
        ${copiedFrom}::uuid)`;
  };
  const move = (draftId: string, expectedRevision = 1, context = owner, senderIdentityId = targetSender.id) =>
    moveDraft({ context, mailboxId: source, draftId, targetMailboxId: target, senderIdentityId, expectedRevision });
  const readVersion = async (mailboxId: string) =>
    (await sql<{ version: string }[]>`SELECT version::text FROM mail.mailbox_read_versions WHERE mailbox_id = ${mailboxId}::uuid`)[0]
      ?.version ?? null;

  beforeAll(async () => {
    owner = await user("owner");
    admin = await user("admin", true);
    writerOfA = await user("writer-a");
    assignedInB = await user("assigned-b");
    other = await user("other");
    source = value(await createMailbox(owner, { name: `Move source ${suffix}`, description: "Test fixture" })).id;
    target = value(await createMailbox(owner, { name: `Move target ${suffix}`, description: "Test fixture" })).id;
    mailboxes.push(source, target);
    value(await grantMailboxAccess({ context: owner, mailboxId: source, principal: writerOfA.accessSubject, permission: "write" }));
    value(await grantMailboxAccess({ context: owner, mailboxId: source, principal: assignedInB.accessSubject, permission: "write" }));
    value(
      await grantMailboxAccess({
        context: owner,
        mailboxId: target,
        principal: assignedInB.accessSubject,
        permission: "write",
        scope: "assigned",
      }),
    );
    for (const box of [source, target])
      value(await grantMailboxAccess({ context: owner, mailboxId: box, principal: other.accessSubject, permission: "write" }));
    sourceSender = await sender(source);
    targetSender = await sender(target);
    unverifiedTargetSender = await sender(target, "unverified");
    sourceSignature = await signature(source, "Regards, Source");
    targetSignature = await signature(target, "Regards, Target");
    await sql`INSERT INTO mail.compose_signature_defaults (mailbox_id, sender_identity_id, template_id)
      VALUES (${target}::uuid, ${targetSender.id}::uuid, ${targetSignature}::uuid)`;
  });
  afterAll(async () => {
    const access = await sql<{ access_id: string }[]>`
      SELECT access_id FROM mail.mailbox_access WHERE mailbox_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxes}::jsonb))
    `;
    await sql`DELETE FROM mail.mailboxes WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxes}::jsonb))`;
    await sql`DELETE FROM mail.message_part_blobs WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${blobs}::jsonb))`;
    await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${access.map((x) => x.access_id)}::jsonb))`;
    await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${users}::jsonb))`;
  });

  test("a new message moves with its attachments, takes the target sender's signature, and both mailboxes refresh", async () => {
    const draftId = await draft();
    await attach(draftId);
    const before = { source: await readVersion(source), target: await readVersion(target) };
    const moved = value(await move(draftId));
    expect(moved).toMatchObject({ mailboxId: target, senderIdentityId: targetSender.id, revision: 2 });
    const [row] = await sql<{ mailbox_id: string; signature_template_id: string | null; body_markdown: string }[]>`
      SELECT mailbox_id, signature_template_id, body_markdown FROM mail.drafts WHERE id = ${draftId}::uuid`;
    expect(row).toEqual({ mailbox_id: target, signature_template_id: targetSignature, body_markdown: "Moving body" });
    const [attachments] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM mail.draft_attachments WHERE draft_id = ${draftId}::uuid AND removed_at IS NULL`;
    expect(attachments?.n).toBe(1);
    expect(value(await getDraft(owner, target, draftId)).attachments).toHaveLength(1);
    expect(await readVersion(source)).not.toBe(before.source);
    expect(await readVersion(target)).not.toBe(before.target);
    const events = await sql<{ mailbox_id: string; action: string; metadata: Record<string, unknown> }[]>`
      SELECT mailbox_id, action, metadata FROM mail.activity_events WHERE target_id = ${draftId}::uuid ORDER BY id`;
    expect(events).toEqual([
      { mailbox_id: source, action: "draft.discarded", metadata: { revision: 2, reason: "moved", movedToMailboxId: target } },
      { mailbox_id: target, action: "draft.created", metadata: { revision: 2, moved: "in", movedFromMailboxId: source } },
    ]);
    // The public feed keeps the markers and drops the other mailbox's internal ID; no name is stored at all.
    const projected = await projectActivityItems(
      events.map((row) => ({ conversationId: null, targetType: "draft", targetId: draftId, metadata: row.metadata })),
    );
    expect(projected.map((item) => item.metadata)).toEqual([
      { revision: 2, reason: "moved", movedToMailboxId: null },
      { revision: 2, moved: "in", movedFromMailboxId: null },
    ]);
    expect(JSON.stringify(projected)).not.toContain("Move target");
    expect(JSON.stringify(projected)).not.toContain("Move source");
    const exports = await sql<{ mailbox_id: string }[]>`SELECT mailbox_id FROM mail.draft_provider_snapshots
      WHERE draft_id = ${draftId}::uuid AND direction = 'export' AND state = 'prepared'`;
    expect(exports.map((snapshot) => snapshot.mailbox_id)).toEqual([target]);
    // A repeat of the same request after a lost response returns the moved draft unchanged.
    expect(value(await move(draftId))).toMatchObject({ mailboxId: target, revision: 2 });
    expect((await getDraft(owner, source, draftId)).ok).toBe(false);
  });

  test("a stale revision is a conflict that names the current revision", async () => {
    const draftId = await draft();
    expect(await move(draftId, 5)).toMatchObject({ ok: false, error: { code: "CONFLICT", status: 409, revision: 1 } });
  });

  test("only a new, unsent draft without a pending send can move, and never to its own mailbox", async () => {
    const draftId = await draft();
    expect(
      await moveDraft({
        context: owner,
        mailboxId: source,
        draftId,
        targetMailboxId: source,
        senderIdentityId: sourceSender.id,
        expectedRevision: 1,
      }),
    ).toMatchObject({ ok: false, error: { code: "DRAFT_MOVE_NOT_ALLOWED", reason: "same_mailbox" } });
    const scheduled = await draft({ state: "scheduled" });
    expect(await move(scheduled)).toMatchObject({ ok: false, error: { code: "DRAFT_MOVE_NOT_ALLOWED", reason: "not_draft_state" } });
    const frozen = await draft();
    await sql`UPDATE mail.drafts SET doc_frozen_cursor = 'frozen' WHERE id = ${frozen}::uuid`;
    expect(await move(frozen)).toMatchObject({ ok: false, error: { code: "DRAFT_MOVE_NOT_ALLOWED", reason: "send_pending" } });
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, participant_summary, latest_message_at)
      VALUES (${newShortId()}, ${source}::uuid, 'Thread', 'lea@outside.test', now()) RETURNING id`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${source}::uuid, ${`<reply-${newShortId()}@example.test>`}, 'Thread', now(), 1, ${new Bun.CryptoHasher("sha256").update(newShortId()).digest("hex")}, 'complete')
      RETURNING id`;
    const reply = await draft();
    await sql`UPDATE mail.drafts SET intent = 'reply', conversation_id = ${conversation!.id}::uuid,
      source_message_id = ${message!.id}::uuid WHERE id = ${reply}::uuid`;
    expect(await move(reply)).toMatchObject({ ok: false, error: { code: "DRAFT_MOVE_NOT_ALLOWED", reason: "not_new_message" } });
  });

  test("it needs mailbox-wide write in both mailboxes and a verified sender of the target", async () => {
    const draftId = await draft();
    expect(await move(draftId, 1, writerOfA)).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
    expect(await move(draftId, 1, assignedInB)).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
    expect(await move(draftId, 1, owner, unverifiedTargetSender.id)).toMatchObject({
      ok: false,
      error: { code: "SENDER_IDENTITY_UNVERIFIED" },
    });
    expect(value(await getDraft(owner, source, draftId))).toMatchObject({ mailboxId: source, revision: 1 });
  });

  test("a lease another person holds refuses the move", async () => {
    const draftId = await draft();
    value(await acquireDraftLease({ context: other, mailboxId: source, draftId }));
    expect(await move(draftId)).toMatchObject({ ok: false, error: { code: "DRAFT_LEASE_HELD", status: 409 } });
  });

  test("an attachment copied from a message whose attachments a policy blocks refuses the move and changes nothing", async () => {
    const domain = `blocked-move-${suffix}.example`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${source}::uuid, ${`<blocked-${suffix}@example.test>`}, 'Blocked', now(), 1, ${new Bun.CryptoHasher("sha256").update(newShortId()).digest("hex")}, 'complete')
      RETURNING id`;
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, display_name, email, normalized_email)
      VALUES (${message!.id}::uuid, 'from', 0, 'Sender', ${`sender@${domain}`}, ${`sender@${domain}`})`;
    const draftId = await draft();
    await attach(draftId, message!.id);
    const policy = value(
      await createPolicy({ context: admin, input: { disposition: "deny", target: "sender_domain", value: domain, enabled: true } }),
    );
    try {
      expect(await move(draftId)).toMatchObject({ ok: false, error: { code: "ATTACHMENTS_BLOCKED", status: 403 } });
      expect(value(await getDraft(owner, source, draftId))).toMatchObject({ mailboxId: source, revision: 1 });
    } finally {
      value(await deletePolicy(admin, policy.id));
    }
    // Without the policy the same attachment moves along.
    expect(value(await move(draftId))).toMatchObject({
      mailboxId: target,
      attachments: [expect.objectContaining({ filename: "plan.pdf" })],
    });
  });

  test("the source mailbox's recovery copies stay behind, so the target never reads text removed in the source", async () => {
    const draftId = await draft();
    // A stale edit stores the submitted text as a recovery copy.
    expect(
      await updateDraft({
        context: owner,
        mailboxId: source,
        draftId,
        expectedRevision: 2,
        input: { senderIdentityId: sourceSender.id, subject: "Moving subject", body: "Text removed on purpose" },
      }),
    ).toMatchObject({ ok: false, error: { status: 409 } });
    expect(value(await listDraftRecoveryCopies({ context: owner, mailboxId: source, draftId }))).toHaveLength(1);
    value(await move(draftId));
    expect(value(await listDraftRecoveryCopies({ context: owner, mailboxId: target, draftId }))).toEqual([]);
  });

  test("a file restored from a recovery copy keeps its source message, so a policy on that source still refuses the move", async () => {
    const domain = `restored-move-${suffix}.example`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${source}::uuid, ${`<restored-${suffix}@example.test>`}, 'Restored', now(), 1,
        ${new Bun.CryptoHasher("sha256").update(newShortId()).digest("hex")}, 'complete')
      RETURNING id`;
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, display_name, email, normalized_email)
      VALUES (${message!.id}::uuid, 'from', 0, 'Sender', ${`sender@${domain}`}, ${`sender@${domain}`})`;
    const draftId = await draft();
    await attach(draftId, message!.id);
    const lease = value(await acquireDraftLease({ context: owner, mailboxId: source, draftId }));
    const copies = () => listDraftRecoveryCopies({ context: owner, mailboxId: source, draftId }).then(value);
    const restore = async (recoveryCopyId: string) => {
      const current = value(await getDraft(owner, source, draftId));
      return value(
        await restoreDraftRecoveryCopy({
          context: owner,
          mailboxId: source,
          draftId,
          recoveryCopyId,
          expectedRevision: current.revision,
          leaseToken: lease.token,
        }),
      );
    };
    // A stale edit stores copy one. Restoring it keeps the current files, with their source, in copy two.
    await updateDraft({
      context: owner,
      mailboxId: source,
      draftId,
      expectedRevision: 2,
      input: { senderIdentityId: sourceSender.id, subject: "Moving subject", body: "Older text" },
    });
    await restore((await copies())[0]!.id);
    const [withFiles] = await sql<{ id: string }[]>`SELECT id FROM mail.draft_recovery_copies
      WHERE draft_id = ${draftId}::uuid AND has_attachment_snapshot AND restored_at IS NULL`;
    if (!withFiles) throw new Error("Restoring did not keep the files in a recovery copy");
    // The file goes, then comes back from copy two.
    await sql`UPDATE mail.draft_attachments SET removed_at = now() WHERE draft_id = ${draftId}::uuid AND removed_at IS NULL`;
    await restore(withFiles.id);
    const [restored] = await sql<{ source: string | null }[]>`SELECT copied_source_message_id AS source FROM mail.draft_attachments
      WHERE draft_id = ${draftId}::uuid AND removed_at IS NULL`;
    expect(restored?.source).toBe(message!.id);
    const policy = value(
      await createPolicy({ context: admin, input: { disposition: "deny", target: "sender_domain", value: domain, enabled: true } }),
    );
    try {
      const current = value(await getDraft(owner, source, draftId));
      expect(await move(draftId, current.revision)).toMatchObject({ ok: false, error: { code: "ATTACHMENTS_BLOCKED" } });
    } finally {
      value(await deletePolicy(admin, policy.id));
    }
  });

  test("a shared draft moves with a new document generation that names the target's sender", async () => {
    const draftId = await draft({ mode: "shared" });
    const opened = value(await readDraftDocument({ context: owner, mailboxId: source, draftId }));
    const moved = value(await move(draftId, opened.revision));
    expect(moved).toMatchObject({ mailboxId: target, revision: opened.revision + 1 });
    const reopened = value(await readDraftDocument({ context: owner, mailboxId: target, draftId }));
    expect(BigInt(reopened.generation)).toBe(BigInt(opened.generation) + 1n);
    expect(reopened.durable.content.senderIdentityId).toBe(targetSender.short_id);
    expect((await readDraftDocument({ context: owner, mailboxId: source, draftId })).ok).toBe(false);
  });

  test("a move costs a fixed number of statements, and a copied attachment one source assessment more", async () => {
    const plain = await draft();
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${source}::uuid, ${`<metered-${suffix}@example.test>`}, 'Metered', now(), 1,
        ${new Bun.CryptoHasher("sha256").update(newShortId()).digest("hex")}, 'complete')
      RETURNING id`;
    const copied = await draft();
    await attach(copied, message!.id);
    const meter = await meterSql();
    try {
      const count = async (draftId: string) => (await meter.during(async () => void value(await move(draftId)))).length;
      // Mailbox-wide write is checked for the lease and for both mailboxes; the last five wake the provider export.
      expect(await count(plain)).toBe(37);
      // One assessment per source mailbox, whatever the number of copied files: message, policy and outgoing reads.
      expect(await count(copied)).toBe(42);
    } finally {
      await meter.close();
    }
  });

  test("the From picker lists the senders of mailboxes with mailbox-wide write, in one bounded read", async () => {
    const listed = value(await listWritableSenderIdentities(owner)).items.filter((item) => mailboxes.includes(item.mailboxId));
    expect(listed.map((item) => [item.mailboxName, item.id])).toEqual([
      [`Move source ${suffix}`, sourceSender.id],
      // No default sender in the target: by label, "Sender unverified" before "Sender verified".
      [`Move target ${suffix}`, unverifiedTargetSender.id],
      [`Move target ${suffix}`, targetSender.id],
    ]);
    expect(listed.find((item) => item.id === unverifiedTargetSender.id)?.status).toBe("unverified");
    // Assigned-only write in the target reaches no new message there, so its senders are not offered.
    const assigned = value(await listWritableSenderIdentities(assignedInB)).items;
    expect(assigned.map((item) => item.mailboxId)).toEqual([source]);
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        value(await listWritableSenderIdentities(owner));
      });
      expect(statements).toHaveLength(3);
    } finally {
      await meter.close();
    }
  });
});
