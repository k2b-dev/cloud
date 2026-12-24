import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import {
  assertPublicAttachmentDownloadAccess,
  claimPublicAttachmentDownload,
  createPublicAttachmentLink,
  getPublicAttachmentLinkPresentation,
  hashAttachmentLinkToken,
  inspectPublicAttachmentDownload,
  listPublicAttachmentLinks,
  revokePublicAttachmentLink,
  unlockPublicAttachmentLink,
} from "./attachment-links";
import type { MailRequestContext } from "./auth";
import { getMailboxDetails } from "./mailbox-details";
import { createMailbox } from "./mailboxes";
import { storeReadableBlob } from "./message-blobs";
import { createPolicy, deletePolicy } from "./security";

const ssrRoot = mkdtempSync(resolve(tmpdir(), "mail-attachment-link-ssr-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: ssrRoot });

process.once("exit", () => rmSync(ssrRoot, { recursive: true, force: true }));

const { publicAttachmentRoutes } = await import("../frontend/public-attachments");

const suite = suiteFor("database", "nats");

const contextFor = (user: { id: string; uid: string; admin: boolean }): MailRequestContext => ({
  actor: {
    kind: "user",
    user: {
      id: user.id,
      uid: user.uid,
      provider: "local",
      profile: "user",
      displayName: user.uid,
      givenName: user.uid,
      sn: "Test",
      mail: `${user.uid}@example.com`,
      roles: user.admin ? ["admin", "user"] : ["user"],
      memberofGroupIds: [],
      memberofGroups: [],
      admin: user.admin,
    } as never,
  },
  accessSubject: { type: "user", userId: user.id },
  requestId: `attachment-links-${user.uid}`,
});

suite("public attachment links", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const accessIds: string[] = [];
  const blobIds: string[] = [];
  const bytes = Buffer.from("public attachment bytes");
  let adminContext: MailRequestContext;
  let writerContext: MailRequestContext;
  let mailboxId: string;
  let messageId: string;
  let attachmentId: string;
  let originalAppUrl: Awaited<ReturnType<typeof coreSettings.read<string>>> | undefined;

  beforeAll(async () => {
    originalAppUrl = await coreSettings.read<string>("app.url");
    if (originalAppUrl.stored === "unreadable") throw new Error("Attachment-link fixture cannot read app.url");
    await coreSettings.set("app.url", "https://mail-attachments.example.test");
    const users = await sql<{ id: string; uid: string; admin: boolean }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES
        (${`attachment-admin-${suffix}`}, 'local', 'user', 'Attachment Admin', true),
        (${`attachment-writer-${suffix}`}, 'local', 'user', 'Attachment Writer', false)
      RETURNING id, uid, admin
    `;
    const admin = users.find((user) => user.admin);
    const writer = users.find((user) => !user.admin);
    if (!admin || !writer) throw new Error("Failed to create attachment-link users");
    userIds.push(...users.map((user) => user.id));
    adminContext = contextFor(admin);
    writerContext = contextFor(writer);

    const mailbox = await createMailbox(adminContext, { name: `Attachment links ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const writerAccess = await grantMailboxAccess({
      context: adminContext,
      mailboxId,
      principal: { type: "user", userId: writer.id },
      permission: "write",
    });
    if (!writerAccess.ok) throw new Error(writerAccess.error.message);
    accessIds.push(writerAccess.data.id);

    const blob = await storeReadableBlob(Readable.from([bytes]), bytes.byteLength);
    blobIds.push(blob.id);
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id,
        mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status
      ) VALUES (${newShortId()},
        ${mailboxId}::uuid, ${`<attachment-links-${suffix}@example.com>`}, 'Public attachment', now(),
        ${bytes.byteLength}, ${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0")}, 'complete'
      )
      RETURNING id
    `;
    if (!message) throw new Error("Failed to create attachment-link message");
    messageId = message.id;
    const [part] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_parts (
        message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status
      ) VALUES (
        ${messageId}::uuid, '1', 'text/plain', 'attachment', 'private-name.txt', ${bytes.byteLength},
        ${blob.id}::uuid, 'complete'
      )
      RETURNING id
    `;
    const [attachment] = await sql<{ id: string }[]>`
      INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, size_bytes, blob_id)
      VALUES (${newShortId()},
        ${messageId}::uuid, ${part!.id}::uuid, 'private-name.txt', 'text/plain', 'attachment',
        ${bytes.byteLength}, ${blob.id}::uuid
      )
      RETURNING id
    `;
    if (!attachment) throw new Error("Failed to create attachment-link attachment");
    attachmentId = attachment.id;
  });

  afterAll(async () => {
    if (originalAppUrl?.stored === "readable") await coreSettings.set("app.url", originalAppUrl.value);
    else if (originalAppUrl?.stored === "none") await coreSettings.remove("app.url");
    const ownerAccess = await sql<{ access_id: string }[]>`
      SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid
    `;
    accessIds.push(...ownerAccess.map((row) => row.access_id));
    await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    if (accessIds.length > 0) {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${accessIds}::jsonb))`;
    }
    if (blobIds.length > 0) {
      await sql`DELETE FROM mail.message_part_blobs WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${blobIds}::jsonb))`;
    }
    await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
  });

  const createLink = (input: { password?: string; maxDownloads?: number; expiresAt?: string } = {}) =>
    createPublicAttachmentLink({
      context: adminContext,
      mailboxId,
      sourceKind: "message",
      sourceId: messageId,
      attachmentId,
      input,
    });

  test("pages all attachment links within one millisecond exactly once", async () => {
    const expected: string[] = [];
    try {
      for (const micros of [100, 200, 200, 300, 400]) {
        const result = await createLink();
        if (!result.ok) throw new Error(result.error.message);
        expected.push(result.data.link.id);
        await sql`UPDATE mail.attachment_links SET created_at = ${`2026-01-01T00:00:00.000${micros}Z`}::timestamptz
          WHERE id = ${result.data.link.id}::uuid`;
      }
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const result = await listPublicAttachmentLinks(adminContext, mailboxId, { limit: 2, cursor });
        if (!result.ok) throw new Error(result.error.message);
        seen.push(...result.data.items.filter((item) => expected.includes(item.id)).map((item) => item.id));
        expect(
          result.data.items.filter((item) => expected.includes(item.id)).every((item) => item.createdAt === "2026-01-01T00:00:00.000Z"),
        ).toBe(true);
        cursor = result.data.nextCursor ?? undefined;
        if (!cursor) break;
      }
      expect(cursor).toBeUndefined();
      expect(seen.sort()).toEqual(expected.sort());
      expect(new Set(seen).size).toBe(expected.length);
      const legacy = Buffer.from(JSON.stringify({ version: 1, createdAt: "2027-01-01T00:00:00.000Z", id: crypto.randomUUID() })).toString(
        "base64url",
      );
      const result = await listPublicAttachmentLinks(adminContext, mailboxId, { limit: 2, cursor: legacy });
      expect(result.ok && result.data.items.length).toBe(2);
    } finally {
      for (const id of expected) await sql`DELETE FROM mail.attachment_links WHERE id = ${id}::uuid`;
    }
  });

  test("enforces Admin access, stores only hashes, and paginates every link", async () => {
    const first = await createLink({ password: " exact secret ", maxDownloads: 5, expiresAt: "2099-01-01T00:00:00.000Z" });
    const second = await createLink();
    const third = await createLink();
    expect(first.ok && second.ok && third.ok).toBe(true);
    if (!first.ok || !second.ok || !third.ok) return;
    expect(first.data.link).toMatchObject({ mailboxId, sourceKind: "message", sourceId: messageId });

    const denied = await createPublicAttachmentLink({
      context: writerContext,
      mailboxId,
      sourceKind: "message",
      sourceId: messageId,
      attachmentId,
      input: {},
    });
    expect(denied.ok).toBe(false);
    expect((await listPublicAttachmentLinks(writerContext, mailboxId)).ok).toBe(false);
    expect((await revokePublicAttachmentLink({ context: writerContext, mailboxId, linkId: first.data.link.id })).ok).toBe(false);
    const writer = await getMailboxDetails(writerContext, mailboxId);
    expect(writer.ok && writer.data.activeLinks).toBeUndefined();
    const before = await getMailboxDetails(adminContext, mailboxId);
    expect(before.ok && before.data.activeLinks).toBe(3);

    const token = first.data.url.split("/").at(-1)!;
    const [stored] = await sql<{ token_hash: string; password_hash: string | null }[]>`
      SELECT token_hash, password_hash FROM mail.attachment_links WHERE id = ${first.data.link.id}::uuid
    `;
    expect(stored?.token_hash).toBe(hashAttachmentLinkToken(token));
    expect(stored?.token_hash).not.toContain(token);
    expect(stored?.password_hash).not.toBe(" exact secret ");

    await sql`UPDATE mail.attachment_links SET created_at = '2026-07-21T10:00:00Z' WHERE id = ${first.data.link.id}::uuid`;
    await sql`UPDATE mail.attachment_links SET created_at = '2026-07-21T11:00:00Z' WHERE id = ${second.data.link.id}::uuid`;
    await sql`UPDATE mail.attachment_links SET created_at = '2026-07-21T12:00:00Z' WHERE id = ${third.data.link.id}::uuid`;

    const newest = await listPublicAttachmentLinks(adminContext, mailboxId, { limit: 2 });
    expect(newest.ok).toBe(true);
    if (!newest.ok) return;
    expect(newest.data.items.map((link) => link.id)).toEqual([third.data.link.id, second.data.link.id]);
    expect(newest.data.nextCursor).not.toBeNull();
    expect(newest.data.items[0]).not.toHaveProperty("url");

    const older = await listPublicAttachmentLinks(adminContext, mailboxId, { limit: 2, cursor: newest.data.nextCursor! });
    expect(older.ok).toBe(true);
    if (!older.ok) return;
    expect(older.data.items.some((link) => link.id === first.data.link.id)).toBe(true);
    expect(older.data.nextCursor).toBeNull();

    const malformed = await listPublicAttachmentLinks(adminContext, mailboxId, { cursor: "not-a-cursor" });
    expect(malformed.ok).toBe(false);
    const revoked = await revokePublicAttachmentLink({ context: adminContext, mailboxId, linkId: first.data.link.id });
    expect(revoked.ok && revoked.data.revokedAt).toBeTruthy();
    const after = await getMailboxDetails(adminContext, mailboxId);
    expect(after.ok && after.data.activeLinks).toBe(2);
    expect((await getPublicAttachmentLinkPresentation(second.data.url.split("/").at(-1)!)).ok).toBe(true);
  });

  test("a draft link shares its file until revocation or removal, without deleting the draft", async () => {
    const [identity] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, from_address, label)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'draft@example.test', 'Draft')
      RETURNING id
    `;
    const [draft] = await sql<{ id: string }[]>`
      INSERT INTO mail.drafts (short_id, mailbox_id, sender_identity_id, author_kind, last_editor_kind)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${identity!.id}::uuid, 'system', 'system')
      RETURNING id
    `;
    const [attachment] = await sql<{ id: string }[]>`
      INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
      SELECT ${newShortId()}, ${draft!.id}::uuid, id, 'draft.txt', 'text/plain', byte_length, content_hash, 0
      FROM mail.message_part_blobs WHERE id = ${blobIds[0]}::uuid
      RETURNING id
    `;
    const share = () =>
      createPublicAttachmentLink({
        context: adminContext,
        mailboxId,
        sourceKind: "draft",
        sourceId: draft!.id,
        attachmentId: attachment!.id,
        input: {},
      });
    const first = await share();
    if (!first.ok) throw new Error(first.error.message);
    const token = first.data.url.split("/").at(-1)!;
    expect((await unlockPublicAttachmentLink(token)).ok).toBe(true);
    expect((await revokePublicAttachmentLink({ context: adminContext, mailboxId, linkId: first.data.link.id })).ok).toBe(true);
    expect((await unlockPublicAttachmentLink(token)).ok).toBe(false);
    const second = await share();
    if (!second.ok) throw new Error(second.error.message);
    const before = await getMailboxDetails(adminContext, mailboxId);
    await sql`UPDATE mail.draft_attachments SET removed_at = now() WHERE id = ${attachment!.id}::uuid`;
    expect((await unlockPublicAttachmentLink(second.data.url.split("/").at(-1)!)).ok).toBe(false);
    const after = await getMailboxDetails(adminContext, mailboxId);
    if (!before.ok || !after.ok) throw new Error("Missing mailbox details");
    expect(after.data.activeLinks).toBe(before.data.activeLinks! - 1);
  });

  test("allows only one first claim at a one-download limit", async () => {
    const created = await createLink({ maxDownloads: 1 });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const token = created.data.url.split("/").at(-1)!;
    const [grantA, grantB] = await Promise.all([unlockPublicAttachmentLink(token), unlockPublicAttachmentLink(token)]);
    expect(grantA.ok && grantB.ok).toBe(true);
    if (!grantA.ok || !grantB.ok) return;

    const claims = await Promise.all([
      claimPublicAttachmentDownload({ publicToken: token, grantToken: grantA.data.grantToken }),
      claimPublicAttachmentDownload({ publicToken: token, grantToken: grantB.data.grantToken }),
    ]);
    expect(claims.filter((claim) => claim.ok)).toHaveLength(1);
    const winner = claims[0]!.ok ? grantA.data.grantToken : grantB.data.grantToken;
    expect((await claimPublicAttachmentDownload({ publicToken: token, grantToken: winner })).ok).toBe(true);
    const [count] = await sql<{ download_count: string | number }[]>`
      SELECT download_count FROM mail.attachment_links WHERE id = ${created.data.link.id}::uuid
    `;
    expect(Number(count?.download_count)).toBe(1);
  });

  test("public HTTP rejects abuse, preserves password spaces, and counts a ranged session once", async () => {
    const ranged = await createLink({ maxDownloads: 1 });
    expect(ranged.ok).toBe(true);
    if (!ranged.ok) return;
    const token = ranged.data.url.split("/").at(-1)!;
    const path = `/attachments/${token}`;

    const invalidRange = await publicAttachmentRoutes.request(path, {
      headers: { Range: "bytes=999-", "X-Forwarded-For": uniqueCallerAddress() },
    });
    expect(invalidRange.status).toBe(416);
    const [grantCount] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM mail.attachment_link_grants
      WHERE link_id = ${ranged.data.link.id}::uuid
    `;
    expect(grantCount?.count).toBe(0);
    let [count] = await sql<{ download_count: string | number }[]>`
      SELECT download_count FROM mail.attachment_links WHERE id = ${ranged.data.link.id}::uuid
    `;
    expect(Number(count?.download_count)).toBe(0);

    const firstRange = await publicAttachmentRoutes.request(path, {
      headers: { Range: "bytes=0-5", "X-Forwarded-For": uniqueCallerAddress() },
    });
    expect(firstRange.status).toBe(206);
    expect(Buffer.from(await firstRange.arrayBuffer()).toString()).toBe(bytes.subarray(0, 6).toString());
    const cookie = firstRange.headers.get("set-cookie")?.split(";", 1)[0];
    expect(cookie).toBeTruthy();
    if (process.env.NODE_ENV !== "development") expect(firstRange.headers.get("set-cookie")).toContain("Secure");

    const resumed = await publicAttachmentRoutes.request(path, {
      headers: {
        Range: "bytes=6-11",
        Cookie: cookie!,
        "X-Forwarded-For": uniqueCallerAddress(),
      },
    });
    expect(resumed.status).toBe(206);
    expect(Buffer.from(await resumed.arrayBuffer()).toString()).toBe(bytes.subarray(6, 12).toString());
    [count] = await sql<{ download_count: string | number }[]>`
      SELECT download_count FROM mail.attachment_links WHERE id = ${ranged.data.link.id}::uuid
    `;
    expect(Number(count?.download_count)).toBe(1);

    const protectedLink = await createLink({ password: " secret with spaces " });
    expect(protectedLink.ok).toBe(true);
    if (!protectedLink.ok) return;
    const protectedToken = protectedLink.data.url.split("/").at(-1)!;
    const protectedPath = `/attachments/${protectedToken}`;
    const locked = await publicAttachmentRoutes.request(protectedPath, {
      headers: { "X-Forwarded-For": uniqueCallerAddress() },
    });
    expect(locked.status).toBe(200);
    const lockedHtml = await locked.text();
    expect(lockedHtml).toContain('<footer class="minimal-layout-footer">');
    expect(lockedHtml).toContain('name="password"');
    expect(lockedHtml).not.toContain("private-name.txt");

    const wrong = await publicAttachmentRoutes.request(protectedPath, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": uniqueCallerAddress() },
      body: new URLSearchParams({ password: "wrong" }),
    });
    expect(wrong.status).toBe(404);
    expect(await wrong.text()).not.toContain("private-name.txt");

    const oversized = await publicAttachmentRoutes.request(protectedPath, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": uniqueCallerAddress() },
      body: `password=${"x".repeat(5_000)}`,
    });
    expect(oversized.status).toBe(404);

    const unlocked = await publicAttachmentRoutes.request(protectedPath, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": uniqueCallerAddress() },
      body: new URLSearchParams({ password: " secret with spaces " }),
    });
    expect(unlocked.status).toBe(303);
    // the unlocked attachment comes as a page first (a reload of it never posts the password again): it names the
    // file now, starts the download by itself and offers it as its one action; without `ready` the address downloads
    const publicPath = `/share/mail/attachments/${protectedToken}`;
    expect(unlocked.headers.get("location")).toBe(`${publicPath}?ready`);
    const grantCookie = unlocked.headers.get("set-cookie")!.split(";")[0]!;
    const ready = await publicAttachmentRoutes.request(`${protectedPath}?ready`, {
      headers: { Cookie: grantCookie, "X-Forwarded-For": uniqueCallerAddress() },
    });
    expect(ready.status).toBe(200);
    expect(ready.headers.get("refresh")).toBe(`1; url=${publicPath}`);
    expect(ready.headers.get("cache-control")).toBe("private, no-store");
    const readyHtml = await ready.text();
    expect(readyHtml).toContain("private-name.txt");
    expect(readyHtml).toContain(`href="${publicPath}"`);
    const downloaded = await publicAttachmentRoutes.request(protectedPath, {
      headers: { Cookie: grantCookie, "X-Forwarded-For": uniqueCallerAddress() },
    });
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("content-disposition")).toContain("private-name.txt");
    // `ready` without a grant is the password page, never the file's name
    const stranger = await publicAttachmentRoutes.request(`${protectedPath}?ready`, {
      headers: { "X-Forwarded-For": uniqueCallerAddress() },
    });
    expect(stranger.status).toBe(200);
    expect(await stranger.text()).not.toContain("private-name.txt");
  });

  test("the live claim path refuses expired, revoked, and source-less links", async () => {
    const expired = await createLink();
    const revoked = await createLink();
    const orphaned = await createLink();
    expect(expired.ok && revoked.ok && orphaned.ok).toBe(true);
    if (!expired.ok || !revoked.ok || !orphaned.ok) return;
    const tokenOf = (url: string) => url.split("/").at(-1)!;

    const expiredGrant = await unlockPublicAttachmentLink(tokenOf(expired.data.url));
    const revokedGrant = await unlockPublicAttachmentLink(tokenOf(revoked.data.url));
    const orphanedGrant = await unlockPublicAttachmentLink(tokenOf(orphaned.data.url));
    expect(expiredGrant.ok && revokedGrant.ok && orphanedGrant.ok).toBe(true);
    if (!expiredGrant.ok || !revokedGrant.ok || !orphanedGrant.ok) return;

    await sql`
      UPDATE mail.attachment_links
      SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
      WHERE id = ${expired.data.link.id}::uuid
    `;
    expect((await revokePublicAttachmentLink({ context: adminContext, mailboxId, linkId: revoked.data.link.id })).ok).toBe(true);
    expect(
      (await claimPublicAttachmentDownload({ publicToken: tokenOf(expired.data.url), grantToken: expiredGrant.data.grantToken })).ok,
    ).toBe(false);
    expect(
      (await claimPublicAttachmentDownload({ publicToken: tokenOf(revoked.data.url), grantToken: revokedGrant.data.grantToken })).ok,
    ).toBe(false);

    // Losing the source attachment must make the link behave exactly like a revoked one.
    expect(
      (await claimPublicAttachmentDownload({ publicToken: tokenOf(orphaned.data.url), grantToken: orphanedGrant.data.grantToken })).ok,
    ).toBe(true);
    await sql`DELETE FROM mail.attachments WHERE id = ${attachmentId}::uuid`;
    expect((await unlockPublicAttachmentLink(tokenOf(orphaned.data.url))).ok).toBe(false);
    expect(
      (await claimPublicAttachmentDownload({ publicToken: tokenOf(orphaned.data.url), grantToken: orphanedGrant.data.grantToken })).ok,
    ).toBe(false);
  });

  test("a message a mailbox rule closes gets no new link, and its existing link stops serving", async () => {
    // a message of its own: earlier tests here take the shared attachment away
    const own = await storeReadableBlob(Readable.from([bytes]), bytes.byteLength);
    blobIds.push(own.id);
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<closed-link-${suffix}@example.com>`}, 'Closed link', now(),
        ${bytes.byteLength}, ${own.contentHash}, 'complete')
      RETURNING id`;
    const [part] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_parts (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
      VALUES (${message!.id}::uuid, '1', 'text/plain', 'attachment', 'plan.txt', ${bytes.byteLength}, ${own.id}::uuid, 'complete')
      RETURNING id`;
    const [attachment] = await sql<{ id: string }[]>`
      INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, size_bytes, blob_id)
      VALUES (${newShortId()}, ${message!.id}::uuid, ${part!.id}::uuid, 'plan.txt', 'text/plain', 'attachment', ${bytes.byteLength}, ${own.id}::uuid)
      RETURNING id`;
    const link = (input: { password?: string } = {}) =>
      createPublicAttachmentLink({
        context: adminContext,
        mailboxId,
        sourceKind: "message",
        sourceId: message!.id,
        attachmentId: attachment!.id,
        input,
      });
    const created = await link();
    const guarded = await link({ password: "open sesame" });
    if (!guarded.ok) throw new Error(guarded.error.message);
    if (!created.ok) throw new Error(created.error.message);
    const publicToken = created.data.url.split("/").at(-1)!;
    const grant = await unlockPublicAttachmentLink(publicToken);
    if (!grant.ok) throw new Error(grant.error.message);
    const open = await inspectPublicAttachmentDownload({ publicToken, grantToken: grant.data.grantToken });
    if (!open.ok) throw new Error(open.error.message);
    const domain = `closed-link-${suffix}.example`;
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, display_name, email, normalized_email)
      VALUES (${message!.id}::uuid, 'from', 0, 'Sender', ${`sender@${domain}`}, ${`sender@${domain}`})`;
    const policy = await createPolicy({
      context: adminContext,
      input: { disposition: "deny", target: "sender_domain", value: domain, enabled: true },
    });
    if (!policy.ok) throw new Error(policy.error.message);
    try {
      expect(await link()).toMatchObject({ ok: false, error: { code: "ATTACHMENTS_BLOCKED", status: 403 } });
      expect(await inspectPublicAttachmentDownload({ publicToken, grantToken: grant.data.grantToken })).toMatchObject({
        ok: false,
        error: { status: 404 },
      });
      // between the first and the last chunk only the link is checked; before the last one the rule refuses it
      await assertPublicAttachmentDownloadAccess(open.data.linkId, grant.data.grantToken, false);
      await expect(assertPublicAttachmentDownloadAccess(open.data.linkId, grant.data.grantToken, true)).rejects.toThrow();
      // every public step answers exactly as for a link that does not exist: 404, the same body, no cookie, no grant
      const gone = await publicAttachmentRoutes.request(`/attachments/${"x".repeat(publicToken.length)}`, {
        headers: { "X-Forwarded-For": uniqueCallerAddress() },
      });
      const goneBody = await gone.text();
      expect(gone.status).toBe(404);
      const guardedPath = `/attachments/${guarded.data.url.split("/").at(-1)!}`;
      const answers = [
        await publicAttachmentRoutes.request(`/attachments/${publicToken}`, { headers: { "X-Forwarded-For": uniqueCallerAddress() } }),
        await publicAttachmentRoutes.request(`/attachments/${publicToken}`, {
          headers: { Range: "bytes=999999-", "X-Forwarded-For": uniqueCallerAddress() },
        }),
        await publicAttachmentRoutes.request(guardedPath, { headers: { "X-Forwarded-For": uniqueCallerAddress() } }),
        await publicAttachmentRoutes.request(guardedPath, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": uniqueCallerAddress() },
          body: new URLSearchParams({ password: "open sesame" }),
        }),
      ];
      for (const answer of answers) {
        expect({ status: answer.status, cookie: answer.headers.get("set-cookie"), range: answer.headers.get("content-range") }).toEqual({
          status: 404,
          cookie: null,
          range: null,
        });
        expect(await answer.text()).toBe(goneBody);
      }
      expect(await getPublicAttachmentLinkPresentation(guarded.data.url.split("/").at(-1)!)).toMatchObject({
        ok: false,
        error: { status: 404 },
      });
      expect(await unlockPublicAttachmentLink(guarded.data.url.split("/").at(-1)!, "open sesame")).toMatchObject({ ok: false });
      const [grants] = await sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM mail.attachment_link_grants WHERE link_id = ${guarded.data.link.id}::uuid`;
      expect(grants?.count).toBe(0);
    } finally {
      await deletePolicy(adminContext, policy.data.id);
    }
  });
});
