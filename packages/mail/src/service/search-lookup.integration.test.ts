import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { createMailbox } from "./mailboxes";

const suite = suiteFor("database", "nats", "valkey");
const MESSAGES = 20;

/**
 * Mail answers a lookup of known mails, such as the ones a person opened recently, as the same search limited to
 * those mails. Its statements grow with the mailboxes involved, never with the mails: one asked mail and twenty in
 * one mailbox cost the same.
 */
suite("Mail looks up known mails with a fixed number of statements", () => {
  const suffix = newShortId();
  let owner: CapabilityExecutionContext;
  let outsider: CapabilityExecutionContext;
  let mailboxId = "";
  const shortIds: string[] = [];
  const userIds: string[] = [];

  const createUser = async (name: string): Promise<CapabilityExecutionContext> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail, admin)
      VALUES (${`mail-lookup-${name}-${suffix}`}, 'local', 'user', ${name}, ${`${name}-${suffix}@internal.test`}, false) RETURNING id`;
    if (!row) throw new Error("Missing lookup fixture user");
    userIds.push(row.id);
    const user = await accounts.users.get({ id: row.id });
    if (!user) throw new Error("Missing lookup fixture user");
    return withAuthority({
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: row.id },
      user,
      requestId: `mail-lookup-${name}`,
      origin: "assistant",
      locale: "en",
      signal: new AbortController().signal,
    });
  };

  beforeAll(async () => {
    owner = await createUser("owner");
    outsider = await createUser("outsider");
    const mailbox = unwrap(
      await createMailbox(
        { actor: owner.actor, accessSubject: owner.accessSubject, requestId: owner.requestId },
        { name: `Lookup ${suffix}` },
      ),
    );
    mailboxId = mailbox.id;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}, 'active')
      RETURNING id
    `;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'lookup-projects', 'Projects', 'other', 'current')
      RETURNING id
    `;
    for (let item = 0; item < MESSAGES; item++) shortIds.push(newShortId());
    await sql`
      INSERT INTO mail.message_contents (
        short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash,
        hydration_status, plain_text, normalized_subject
      )
      SELECT short_id.value, ${mailboxId}::uuid, '<lookup-' || short_id.position || '@example.com>',
        'Lookup ' || short_id.position, now() - make_interval(mins => short_id.position::int), 128,
        lpad(to_hex(short_id.position), 64, '0'), 'complete', 'Lookup body ' || short_id.position,
        'lookup ' || short_id.position
      FROM jsonb_array_elements_text(${shortIds}::jsonb) WITH ORDINALITY AS short_id(value, position)
    `;
    await sql`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      SELECT ${folder!.id}::uuid, id, 1, row_number() OVER (ORDER BY internal_date, id)
      FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords)
      SELECT id, folder_id, message_id, ARRAY['\\Seen']::text[], ARRAY[]::text[]
      FROM mail.remote_message_refs WHERE folder_id = ${folder!.id}::uuid
    `;
  }, 60_000);

  afterAll(async () => {
    if (mailboxId) {
      await sql`DELETE FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
    if (userIds.length)
      await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
  });

  const lookup = (context: CapabilityExecutionContext, ids: readonly string[]) =>
    mailCapabilities.queries.search.run(
      { query: "", tags: [], limit: ids.length, refs: ids.map((id) => ({ type: "mail.message" as const, id })) },
      context,
    );

  test("one mail and twenty cost the same statements; each comes back as its search row, with its folder", async () => {
    // a first lookup warms the per-process caches, so both measured windows start alike
    await lookup(owner, shortIds.slice(0, 1));
    const meter = await meterSql();
    try {
      let one: Awaited<ReturnType<typeof lookup>> | undefined;
      let twenty: Awaited<ReturnType<typeof lookup>> | undefined;
      const single = await meter.during(async () => {
        one = await lookup(owner, shortIds.slice(0, 1));
      });
      const all = await meter.during(async () => {
        twenty = await lookup(owner, shortIds);
      });
      expect(all).toHaveLength(single.length);
      if (!one?.ok || !twenty?.ok) throw new Error("Expected lookups to answer");
      expect(one.data.data.map((row) => row.ref.id)).toEqual(shortIds.slice(0, 1));
      expect(new Set(twenty.data.data.map((row) => row.ref.id))).toEqual(new Set(shortIds));
      expect(twenty.data.data[0]?.metadata).toContainEqual({ label: "Folder", value: "Projects" });
      expect(twenty.data.data[0]?.location).toBe(`Lookup ${suffix}`);
    } finally {
      await meter.close();
    }
  });

  test("a person without access to the mailbox gets none of its mails", async () => {
    expect(await lookup(outsider, shortIds)).toMatchObject({ ok: true, data: { data: [] } });
  });
});
