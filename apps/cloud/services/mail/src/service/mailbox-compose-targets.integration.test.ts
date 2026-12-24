import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { Hono } from "hono";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import type { MailComposeIntentProps } from "../frontend/_components/mail-compose-intent-state";
import { loadMailComposeIntent } from "../frontend/compose-intent-data";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { listMailboxes } from "./mailboxes";
import { listWritableSenderIdentities } from "./sender-identities";

const suite = suiteFor("database", "nats", "valkey");

suite("Mail compose targets are filtered before the mailbox page limit", () => {
  const suffix = newShortId();
  const userIds: string[] = [];
  const mailboxRows = Array.from({ length: 201 }, (_, index) => ({
    id: crypto.randomUUID(),
    short_id: newShortId(),
    name: `Compose target ${suffix} ${index}`,
    created_at: "2026-10-01T00:00:00.000Z",
    // The sole sending target is strictly older than every decoy, regardless of UUID ordering.
    updated_at: index === 200 ? "2026-10-01T00:00:00.000Z" : "2026-10-02T00:00:00.000Z",
  }));
  const target = mailboxRows[200]!;
  const senderId = crypto.randomUUID();
  const senderShortId = newShortId();
  let reader: MailRequestContext;
  let assignedWriter: MailRequestContext;

  const createUser = async (label: string): Promise<MailRequestContext> => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`mail-compose-target-${label}-${suffix}`}, 'local', 'user', ${label}, false) RETURNING id
    `;
    if (!row) throw new Error("Missing compose target user");
    userIds.push(row.id);
    const user = await accounts.users.get({ id: row.id });
    if (!user) throw new Error("Missing compose target user");
    return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
  };

  beforeAll(async () => {
    reader = await createUser("reader");
    assignedWriter = await createUser("assigned-writer");
    await sql`INSERT INTO mail.mailboxes ${sql(mailboxRows)}`;
    // Bulk grants keep this boundary fixture small in statement count as well as runtime.
    const grants = mailboxRows.flatMap((mailbox) =>
      userIds.map((userId, index) => ({
        id: crypto.randomUUID(),
        user_id: userId,
        permission: mailbox.id === target.id || index === 1 ? "write" : "read",
        mailbox_id: mailbox.id,
        assigned: mailbox.id !== target.id && index === 1,
      })),
    );
    await sql`INSERT INTO auth.access ${sql(grants, "id", "user_id", "permission")}`;
    const links = (assigned: boolean) =>
      grants.filter((grant) => grant.assigned === assigned).map((grant) => ({ mailbox_id: grant.mailbox_id, access_id: grant.id }));
    await sql`INSERT INTO mail.mailbox_access ${sql(links(false))}`;
    await sql`INSERT INTO mail.mailbox_assigned_access ${sql(links(true))}`;
    await sql`
      INSERT INTO mail.sender_identities (id, short_id, mailbox_id, label, from_address, status)
      VALUES (${senderId}::uuid, ${senderShortId}, ${target.id}::uuid, 'Sending target', 'sender@example.test', 'verified'),
        (${crypto.randomUUID()}::uuid, ${newShortId()}, ${mailboxRows[0]!.id}::uuid, 'Decoy', 'decoy@example.test', 'verified')
    `;
  });

  afterAll(async () => {
    await sql`DELETE FROM mail.mailboxes WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxRows.map((row) => row.id)}::jsonb))`;
    await sql`DELETE FROM auth.access WHERE user_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
    await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
  });

  test.each(["read-only", "assigned-only"] as const)("New message finds its only sending mailbox behind 200 %s mailboxes", async (kind) => {
    const context = kind === "read-only" ? reader : assignedWriter;
    const discovery = unwrap(await listMailboxes(context, 200));
    expect(discovery).toHaveLength(200);
    expect(discovery.some((mailbox) => mailbox.id === target.id)).toBe(false);
    expect(discovery.every((mailbox) => (kind === "read-only" ? mailbox.permission === "read" : mailbox.accessScope === "assigned"))).toBe(
      true,
    );

    const app = new Hono<{ Variables: { settings: unknown } }>();
    app.get("/", async (c) => {
      // No contact-directory provider is needed for this isolated compose request.
      c.set("settings", {
        mail: { contact_directory: { app: "", suggest: "", resolve: "", read: "", list_writable_books: "", create: "" } },
      });
      return c.json(await loadMailComposeIntent(c, context, null));
    });
    const response = await app.request("https://cloud.example.test/");
    expect(response.status).toBe(200);
    const intent: MailComposeIntentProps = await response.json();
    expect(intent.mailboxes.map((mailbox) => mailbox.id)).toEqual([target.short_id]);
    expect(intent.initialMailboxId).toBe(target.short_id);
    // The filtered page is complete: one mailbox and one verified sender need no chooser.
    expect(intent.directIdentityId).toBe(senderShortId);
  });

  test("the From picker finds mailbox-wide write behind 200 assigned-only writers", async () => {
    const discovery = unwrap(await listMailboxes(assignedWriter, 200, undefined, undefined, "write"));
    expect(discovery).toHaveLength(200);
    expect(discovery.every((mailbox) => mailbox.accessScope === "assigned")).toBe(true);
    const listed = unwrap(await listWritableSenderIdentities(assignedWriter));
    expect(listed.items.map((identity) => [identity.mailboxId, identity.id])).toEqual([[target.id, senderId]]);
  });
});
