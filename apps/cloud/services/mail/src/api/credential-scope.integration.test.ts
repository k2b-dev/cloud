import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts, serviceAccountCredentials } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { z } from "zod";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { createMailbox } from "../service/mailboxes";
import * as hydrationRuntime from "../service/sync-runtime";
import routes from ".";

suiteFor(
  "database",
  "nats",
  "valkey",
)("Mail collaboration credential admission", () => {
  useRegisteredTestApp("mail");
  test(
    "revoking a provider requires both an admin-capable credential and mailbox administration",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders }) => {
          const user = await accounts.users.get({ id: userId });
          const token = sessionHeaders.cookie?.replace("session_token=", "");
          if (!user || !token) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, token);
          const admin = await serviceAccountCredentials.createApiToken({
            serviceAccountId: keys.accountId,
            name: "Provider administration",
            scopes: ["admin"],
          });
          if (!admin.ok) throw new Error(admin.error.message);
          const mailbox = await createMailbox(
            { actor: { kind: "user", user }, accessSubject: { type: "user", userId } },
            { name: "Provider administration" },
          );
          if (!mailbox.ok) throw new Error(mailbox.error.message);
          const [book] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id=${mailbox.data.id}::uuid`;
          const connection = async () => {
            const [row] = await sql<{ id: string }[]>`INSERT INTO mail.provider_connections
              (owner_mailbox_id, name, email, username, imap_host, imap_port, imap_tls_mode, smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret)
              VALUES (${mailbox.data.id}::uuid, 'Fixture', 'team@example.test', 'team@example.test', 'imap.example.test', 993, 'implicit',
                'smtp.example.test', 587, 'starttls', 'password', 'fixture') RETURNING id`;
            if (!row) throw new Error("Missing fixture connection");
            return row.id;
          };
          const revoke = async (id: string, headers: Record<string, string>, allowed: boolean) => {
            const response = await routes.request(`/mailboxes/${book!.short_id}/connections/${id}`, {
              method: "DELETE",
              headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() },
            });
            expect(response.status).toBe(allowed ? 200 : 403);
            const [state] =
              await sql`SELECT status, encrypted_secret IS NULL AS cleared FROM mail.provider_connections WHERE id=${id}::uuid`;
            expect(state).toEqual({ status: allowed ? "revoked" : "active", cleared: allowed });
          };
          try {
            const first = await connection();
            await revoke(first, keys.write, false);
            await revoke(first, keys.full, true);
            await revoke(await connection(), { authorization: `Bearer ${admin.data.token}` }, true);
            await revoke(await connection(), sessionHeaders, true);
            await sql`UPDATE auth.access SET permission='write' WHERE user_id=${userId}::uuid
              AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id=${mailbox.data.id}::uuid)`;
            await revoke(await connection(), keys.full, false);
          } finally {
            await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id=${mailbox.data.id}::uuid)`;
            await sql`DELETE FROM mail.mailboxes WHERE id=${mailbox.data.id}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id=${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30_000,
  );

  test(
    "Read hydration retries rebuild derived state without changing authority or source content",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders }) => {
          const user = await accounts.users.get({ id: userId });
          const token = sessionHeaders.cookie?.replace("session_token=", "");
          if (!user || !token) throw new Error("Missing fixture");
          const keys = await personalApiKeys(userId, token);
          const mailbox = await createMailbox(
            { actor: { kind: "user", user }, accessSubject: { type: "user", userId } },
            { name: "Derived hydration" },
          );
          if (!mailbox.ok) throw new Error("Missing mailbox");
          const [book] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id=${mailbox.data.id}::uuid`;
          const [resource] = await sql<
            { id: string }[]
          >`INSERT INTO mail.remote_resources(mailbox_id,remote_locator,server_identity,scope_fingerprint,status) VALUES (${mailbox.data.id}::uuid,'{}'::jsonb,'{}'::jsonb,${crypto.randomUUID().replaceAll("-", "").repeat(2)},'active') RETURNING id`;
          const [folder] = await sql<
            { id: string }[]
          >`INSERT INTO mail.folders(short_id,remote_resource_id,stable_key,name,role) VALUES (${newShortId()},${resource!.id}::uuid,${crypto.randomUUID()},'Inbox','inbox') RETURNING id`;
          const [message] = await sql<
            { id: string; short_id: string }[]
          >`INSERT INTO mail.message_contents(short_id,mailbox_id,message_id,subject,normalized_subject,internal_date,size_bytes,content_hash,hydration_status,hydration_attempt,hydration_error_code) VALUES (${newShortId()},${mailbox.data.id}::uuid,${`<${crypto.randomUUID()}@example.test>`},'Original subject','original subject','2026-11-25T12:00:00Z',1,${crypto.randomUUID().replaceAll("-", "").repeat(2)},'failed',3,'BODY_FETCH_FAILED') RETURNING id,short_id`;
          await sql`INSERT INTO mail.remote_message_refs(folder_id,message_id,uid_validity,uid) VALUES (${folder!.id}::uuid,${message!.id}::uuid,1,1)`;
          const queued: string[] = [];
          const enqueue = spyOn(hydrationRuntime, "enqueueMessageHydration").mockImplementation(async (id) => {
            queued.push(id);
          });
          const state = () => sql`SELECT m.subject,m.message_id,m.content_hash,m.size_bytes,m.source_blob_id,
      (SELECT jsonb_agg(a ORDER BY a.id) FROM auth.access a JOIN mail.mailbox_access ma ON ma.access_id=a.id WHERE ma.mailbox_id=m.mailbox_id) AS grants,
      (SELECT jsonb_agg(c ORDER BY c.id) FROM mail.commands c WHERE c.mailbox_id=m.mailbox_id) AS decisions,
      (SELECT jsonb_agg(jsonb_build_object('id',k.id,'scopes',k.scopes,'status',k.status,'expires_at',k.expires_at) ORDER BY k.id) FROM auth.service_account_credentials k WHERE k.service_account_id=${keys.accountId}::uuid) AS credentials
      FROM mail.message_contents m WHERE m.id=${message!.id}::uuid`;
          try {
            const before = await state();
            const response = await routes.request(`/mailboxes/${book!.short_id}/messages/${message!.short_id}/body-request`, {
              method: "POST",
              headers: { ...keys.read, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
              body: JSON.stringify({ retry: true }),
            });
            expect(response.status).toBe(200);
            expect((await response.json()).state).toBe("requested");
            expect(queued).toEqual([message!.id]);
            expect(JSON.stringify(await state()) === JSON.stringify(before)).toBe(true);
            const [derived] =
              await sql`SELECT hydration_status,hydration_attempt,hydration_error_code FROM mail.message_contents WHERE id=${message!.id}::uuid`;
            expect(derived).toMatchObject({ hydration_status: "envelope", hydration_attempt: 0, hydration_error_code: null });
          } finally {
            enqueue.mockRestore();
            await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id=${mailbox.data.id}::uuid)`;
            await sql`DELETE FROM mail.mailboxes WHERE id=${mailbox.data.id}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id=${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30000,
  );

  test(
    "mailbox creation requires Write credentials and keeps session controls",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders }) => {
          const token = sessionHeaders.cookie?.replace("session_token=", "");
          if (!token) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, token);
          const state = () => sql`SELECT
        (SELECT count(*)::int FROM mail.mailboxes WHERE created_by_user_id = ${userId}::uuid) AS mailboxes,
        (SELECT count(*)::int FROM events.outbox WHERE app_id = 'mail') AS outbox,
        (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action = 'mail.mailbox.create') AS audits`;
          try {
            for (const [tier, headers, status] of [
              ["read", keys.read, 403],
              ["write", keys.write, 200],
              ["session", sessionHeaders, 200],
            ] as const) {
              const before = await state();
              const response = await routes.request("/mailboxes", {
                method: "POST",
                headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
                body: JSON.stringify({ name: `Credential create ${tier}` }),
              });
              expect({ tier, status: response.status, error: response.ok ? null : await response.json() }).toMatchObject({ status });
              if (status === 403) expect(await state()).toEqual(before);
              else {
                const [after] = await state();
                expect(after?.mailboxes).toBe(Number(before[0]?.mailboxes) + 1);
              }
            }
          } finally {
            await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id IN (SELECT id FROM mail.mailboxes WHERE created_by_user_id = ${userId}::uuid))`;
            await sql`DELETE FROM mail.mailboxes WHERE created_by_user_id = ${userId}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id = ${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30_000,
  );
  test(
    "durable preference writes require Write credentials while sessions retain their controls",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders }) => {
          const user = await accounts.users.get({ id: userId });
          const sessionToken = sessionHeaders.cookie?.replace("session_token=", "");
          if (!user || !sessionToken) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, sessionToken);
          const mailbox = await createMailbox(
            { actor: { kind: "user", user }, accessSubject: { type: "user", userId } },
            { name: "Credential preference control" },
          );
          if (!mailbox.ok) throw new Error(mailbox.error.message);
          const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailbox.data.id}::uuid`;
          if (!row) throw new Error("Missing fixture mailbox");
          const state = () => sql`SELECT
        (SELECT jsonb_agg(p) FROM mail.personal_mailbox_preferences p WHERE user_id = ${userId}::uuid) AS mailboxes,
        (SELECT jsonb_agg(p) FROM mail.personal_preferences p WHERE user_id = ${userId}::uuid) AS personal`;
          try {
            for (const [method, path, write, session] of [
              ["PATCH", `/mailboxes/${row.short_id}/view`, { large: "split" }, { large: "columns" }],
              ["PATCH", `/mailboxes/${row.short_id}/workspace-preference`, { listShare: 0.25 }, { listShare: 0.75 }],
              [
                "PUT",
                `/mailboxes/${row.short_id}/workspace-preference/seen-hints`,
                { hintId: "toolbar-moved" },
                { hintId: "filters-moved" },
              ],
              ["PATCH", `/mailboxes/${row.short_id}/preference`, { pinned: true, hidden: true }, { pinned: false, hidden: false }],
              ["PUT", "/mailboxes/preferences/focus-notice", {}, {}],
            ] as const) {
              const before = await state();
              for (const [headers, input, status] of [
                [keys.read, write, 403],
                [keys.write, write, 200],
                [sessionHeaders, session, 200],
              ] as const) {
                const response = await routes.request(path, {
                  method,
                  headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
                  body: JSON.stringify(input),
                });
                expect({ path, status: response.status, error: response.ok ? null : await response.json() }).toMatchObject({ status });
                if (status === 403) expect(await state()).toEqual(before);
              }
            }
          } finally {
            await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailbox.data.id}::uuid)`;
            await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox.data.id}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id = ${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30_000,
  );
  test(
    "REST and Actions deny Read credentials and retain Write, full, session and OAuth controls",
    () =>
      withAdminOAuth(
        async ({ userId, readHeaders, writeHeaders, sessionHeaders }) => {
          const user = await accounts.users.get({ id: userId });
          if (!user) throw new Error("Missing fixture user");
          const sessionToken = sessionHeaders.cookie?.replace("session_token=", "");
          if (!sessionToken) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, sessionToken);
          const mailbox = await createMailbox(
            { actor: { kind: "user", user }, accessSubject: { type: "user", userId } },
            { name: "Credential collaboration control" },
          );
          if (!mailbox.ok) throw new Error(mailbox.error.message);
          const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailbox.data.id}::uuid`;
          if (!row) throw new Error("Missing fixture mailbox");
          const http = capabilityHttp("mail", mailCapabilities);
          const request = (headers: Record<string, string>, path: string, method: string, input: unknown) =>
            routes.request(path, {
              method,
              headers: { ...headers, "x-forwarded-for": uniqueCallerAddress(), "content-type": "application/json" },
              body: JSON.stringify(input),
            });
          try {
            for (const transport of ["rest", "capability"] as const) {
              for (const [tier, headers, seedHeaders, allowed] of [
                ["read", keys.read, keys.write, false],
                ["full", keys.full, keys.full, true],
                ["write", keys.write, keys.write, true],
                ["session", sessionHeaders, sessionHeaders, true],
                ["oauth-read", readHeaders, writeHeaders, false],
                ["oauth-write", writeHeaders, writeHeaders, true],
              ] as const) {
                const [conversation] = await sql<{ id: string; short_id: string }[]>`INSERT INTO mail.conversations
              (short_id, mailbox_id, subject, latest_message_at) VALUES (${newShortId()}, ${mailbox.data.id}::uuid, ${`${transport} ${tier}`}, now()) RETURNING id, short_id`;
                if (!conversation) throw new Error("Missing fixture conversation");
                const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
              (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
              VALUES (${newShortId()}, ${mailbox.data.id}::uuid, ${`<${newShortId()}@example.test>`}, 'Credential control', now(), 1,
                ${new Bun.CryptoHasher("sha256").update(conversation.id).digest("hex")}, 'complete') RETURNING id`;
                if (!message) throw new Error("Missing fixture message");
                await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position) VALUES (${conversation.id}::uuid, ${message.id}::uuid, 0)`;
                const base = `/mailboxes/${row.short_id}/conversations/${conversation.short_id}`;
                if (transport === "rest" && (tier === "read" || tier === "oauth-read" || tier === "oauth-write")) {
                  const peerId = crypto.randomUUID();
                  const status = tier === "oauth-read" ? 403 : 200;
                  expect((await request(headers, `${base}/presence`, "PUT", { peerId, mode: "viewing" })).status).toBe(status);
                  expect((await request(headers, `${base}/presence`, "DELETE", { peerId })).status).toBe(status);
                }
                if (["read", "full", "write"].includes(tier))
                  expect((await routes.request(`${base}/comments`, { headers })).status).toBe(200);
                const seedComment = await request(seedHeaders, `${base}/comments`, "POST", { body: "Original comment" });
                expect(seedComment.status).toBe(200);
                const comment = z.object({ id: z.string() }).parse(await seedComment.json());
                expect(
                  (
                    await request(seedHeaders, `${base}/reminder`, "PUT", {
                      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
                      expectedRevision: null,
                    })
                  ).status,
                ).toBe(200);
                const state = () => sql`SELECT
              (SELECT jsonb_agg(c) FROM mail.conversation_comments c WHERE conversation_id = ${conversation.id}::uuid) AS comments,
              (SELECT jsonb_agg(r) FROM mail.conversation_reminders r WHERE conversation_id = ${conversation.id}::uuid) AS reminders,
              (SELECT count(*)::int FROM events.outbox WHERE app_id = 'mail') AS outbox,
              (SELECT count(*)::int FROM notifications.events) AS notifications,
              (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'mail.%') AS audits`;
                for (const [method, path, action, input] of [
                  ["POST", "comments", "conversation.note.create", { body: "New comment" }],
                  [
                    "PATCH",
                    `comments/${comment.id}`,
                    "conversation.comment.update",
                    { commentId: comment.id, body: "Changed comment", expectedRevision: 1 },
                  ],
                  [
                    "DELETE",
                    `comments/${comment.id}`,
                    "conversation.comment.delete",
                    { commentId: comment.id, expectedRevision: allowed ? 2 : 1 },
                  ],
                  [
                    "PUT",
                    "reminder",
                    "conversation.reminder.set",
                    { dueAt: new Date(Date.now() + 172_800_000).toISOString(), expectedRevision: 1 },
                  ],
                  ["DELETE", "reminder", "conversation.reminder.cancel", { expectedRevision: allowed ? 2 : 1 }],
                ] as const) {
                  const before = await state();
                  const response =
                    transport === "rest"
                      ? await request(headers, `${base}/${path}`, method, input)
                      : await http.request(`/api/capabilities/v1/actions/mail/${action}`, {
                          method: "POST",
                          headers: {
                            ...headers,
                            "content-type": "application/json",
                            ...(["conversation.note.create", "conversation.comment.delete"].includes(action)
                              ? { "idempotency-key": crypto.randomUUID() }
                              : {}),
                          },
                          body: JSON.stringify({
                            target: { type: "mail.mailbox", id: row.short_id },
                            input: {
                              ...(action === "conversation.note.create" ? { text: input.body } : input),
                              conversationId: conversation.short_id,
                            },
                          }),
                        });
                  expect({
                    transport,
                    tier,
                    action,
                    status: response.status,
                    error: response.ok ? null : await response.json(),
                  }).toMatchObject({ status: allowed ? 200 : 403 });
                  if (!allowed) expect(await state()).toEqual(before);
                }
              }
            }
          } finally {
            await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailbox.data.id}::uuid)`;
            await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox.data.id}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id = ${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    60_000,
  );
});
