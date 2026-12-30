// The query in the update notes that finds the scheduled mails which Mail may refuse after the changeover. It runs on a
// database of cloud-v0.102.0, and Mail itself says afterwards which mails it still sends.

import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import { newShortId } from "../../../apps/cloud/services/mail/src/lib/short-id";
import {
  commandStillAuthorized,
  type StoredCommandAuthorization,
} from "../../../apps/cloud/services/mail/src/service/command-authorization";
import { createMailbox } from "../../../apps/cloud/services/mail/src/service/mailboxes";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { toPgTextArray } from "../../../packages/cloud/src/services/postgres";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { suiteFor, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const notes = new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url);
const SEND_AT = "2099-01-01T08:00:00Z";
const FULL = ["read", "write", "admin"];

suiteFor(
  "database",
  "valkey",
  "nats",
)("the scheduled mails that the update notes look for", () => {
  test("every mail that Mail refuses after the changeover is in the list, and no mail from the browser", async () => {
    const database = await useMigratedDatabase("scheduled_mails");
    afterAll(() => database.drop());
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES ('scheduled-mails', 'local', 'user', 'Mia Muster') RETURNING id`;
    const user = (await loadCurrentUser({ userId: person!.id }))!;
    const created = await createMailbox(
      { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, requestId: "scheduled-mails" },
      { name: "Office" },
    );
    if (!created.ok) throw new Error(created.error.message);
    const mailbox = created.data.id;
    const [resource] = await sql<
      { id: string }[]
    >`INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailbox}::uuid, '{}', '{}', ${"d".repeat(64)}, 'active') RETURNING id`;
    const [connection] = await sql<{ id: string }[]>`INSERT INTO mail.provider_connections (owner_mailbox_id, name, email, username,
        imap_host, imap_port, imap_tls_mode, smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret, status)
      VALUES (${mailbox}::uuid, 'Office', 'office@example.test', 'office@example.test', 'imap.example.test', 993, 'implicit',
        'smtp.example.test', 465, 'implicit', 'password', 'x', 'active') RETURNING id`;
    const [binding] = await sql<
      { id: string }[]
    >`INSERT INTO mail.provider_bindings (remote_resource_id, connection_id, state, remote_locator,
        verified_scope_fingerprint, verified_secret_revision)
      VALUES (${resource!.id}::uuid, ${connection!.id}::uuid, 'active', '{}', ${"d".repeat(64)}, 1) RETURNING id`;
    const [identity] = await sql<
      { id: string }[]
    >`INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address,
        is_default, status)
      VALUES (${newShortId()}, ${mailbox}::uuid, 'Office', 'Office', 'office@example.test', true, 'verified') RETURNING id`;
    await toReleaseSchema();

    const plan = async (subject: string, by?: { account: string; key: string; scopes: string[]; actsFor: string | null }) => {
      const [draft] = await sql<{ id: string }[]>`INSERT INTO mail.drafts (short_id, mailbox_id, sender_identity_id, subject, author_kind,
          author_id, last_editor_kind, last_editor_id, state)
        VALUES (${newShortId()}, ${mailbox}::uuid, ${identity!.id}::uuid, ${subject}, 'user', ${user.id}::uuid, 'user', ${user.id}::uuid, 'scheduled')
        RETURNING id`;
      const subjectId = by ? (by.actsFor ?? by.account) : user.id;
      const [command] = await sql<{ id: string }[]>`INSERT INTO mail.commands (mailbox_id, kind, actor_kind, actor_id, idempotency_key,
          request_hash, target, payload, access_subject_kind, access_subject_id, credential_id, credential_scopes)
        VALUES (${mailbox}::uuid, 'send', ${by ? "service_account" : "user"}, ${by?.account ?? user.id}::uuid, ${subject}, ${"f".repeat(64)},
          ${{ draftId: draft!.id }}::jsonb, '{}', ${by && !by.actsFor ? "service_account" : "user"}, ${subjectId}::uuid, ${by?.key ?? null}::uuid,
          ${toPgTextArray(by?.scopes ?? [])}::text[]) RETURNING id`;
      await sql`INSERT INTO mail.outbox_submissions (short_id, mailbox_id, draft_id, command_id, sender_identity_id, selected_binding_id,
          stable_message_id, state, requested_at, mime_date)
        VALUES (${newShortId()}, ${mailbox}::uuid, ${draft!.id}::uuid, ${command!.id}::uuid, ${identity!.id}::uuid, ${binding!.id}::uuid,
          ${`<${draft!.id}@example.test>`}, 'scheduled', ${SEND_AT}::timestamptz, ${SEND_AT}::timestamptz)`;
    };
    const account = async (kind: string, object?: string) => {
      const [row] = await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts (name, kind, delegated_user_id, app_id, resource_type, resource_id)
        VALUES (${`Account ${kind}`}, ${kind}, ${kind === "user_delegated" ? user.id : null}::uuid, ${object ? "mail" : null},
          ${object ? "mailbox" : null}, ${object ?? null}) RETURNING id`;
      if (kind !== "user_delegated")
        await sql`WITH granted AS (INSERT INTO auth.access (service_account_id, permission) VALUES (${row!.id}::uuid, 'write') RETURNING id)
          INSERT INTO mail.mailbox_access (mailbox_id, access_id) SELECT ${mailbox}::uuid, id FROM granted`;
      return row!.id;
    };
    const planWithKey = async (name: string, of: string, scopes: string[], used: string, actsFor: string | null = null) => {
      const [key] = await sql<{ id: string }[]>`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix,
          secret_hash, scopes, last_used_at)
        VALUES (${of}::uuid, ${name}, 'api_token', ${createHash("md5").update(name).digest("hex").slice(0, 24)}, 'sha256:x',
          ${toPgTextArray(scopes)}::text[], ${used}::timestamptz) RETURNING id`;
      await plan(name, { account: of, key: key!.id, scopes, actsFor });
    };
    await plan("Browser");
    const personal = await account("user_delegated");
    await planWithKey("Laptop", personal, [], "2026-05-20T08:00:00Z", user.id);
    await planWithKey("Phone", personal, [], "2026-05-10T08:00:00Z", user.id);
    await planWithKey("Limited", personal, ["mail:write"], "2026-05-28T08:00:00Z", user.id);
    await planWithKey("Standalone", await account("standalone"), FULL, "2026-05-20T08:00:00Z");
    await planWithKey("Agent", await account("agent"), FULL, "2026-05-20T08:00:00Z");
    await planWithKey("Mailbox", await account("resource_bound", mailbox), ["write"], "2026-05-20T08:00:00Z");

    const query = (await Bun.file(notes).text()).match(/```sql\n(SELECT mailbox\.name[^`]*)```/)?.[1];
    if (!query) throw new Error("The update notes have no query for scheduled mails");
    const found = await sql.unsafe<{ mailbox: string; subject: string; planned_by: string; key: string }[]>(query);
    const listed = found.map((row) => row.subject);
    expect(found.find((row) => row.subject === "Phone")).toMatchObject({ mailbox: "Office", planned_by: "Mia Muster", key: "Phone" });

    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
    const refused: string[] = [];
    for (const { subject, ...command } of await sql<(StoredCommandAuthorization & { subject: string })[]>`
      SELECT draft.subject, command.id, command.kind, command.target, command.mailbox_id, command.actor_kind, command.actor_id,
        command.initiator_actor_kind, command.initiator_actor_id, command.access_subject_kind, command.access_subject_id,
        command.credential_scopes, command.credential_id, command.credential_expires_at
      FROM mail.commands command JOIN mail.outbox_submissions submission ON submission.command_id = command.id
      JOIN mail.drafts draft ON draft.id = submission.draft_id`)
      if (!(await commandStillAuthorized(command, "write"))) refused.push(subject);

    expect(refused.sort()).toEqual(["Agent", "Limited", "Mailbox", "Phone", "Standalone"]);
    // The key that was used last goes on. Which one that is can still change, so its mail is in the list as well.
    expect(listed.sort()).toEqual([...refused, "Laptop"].sort());
  }, 60_000);
});
