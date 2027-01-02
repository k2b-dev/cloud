import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { accounts, oauthTokens, serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestBrowserSignIn } from "@k2b/cloud/services/session/session.test-fixture";
import { captureTableAction, SHARED_TEXT_NAME } from "@k2b/cloud/shared-text";
import { type Result, unwrap } from "@k2b/stdlib";
import { findTables, gridLine } from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { factsOfSort } from "../../../../../../scripts/fixtures/service-account-facts";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { signedInLimit } from "../../../../../../scripts/fixtures/personal-api-keys";
import app from "../api";
import { mailCapabilities } from "../capabilities";
import { type DraftEditableContent, draftSchema, type MailDraft } from "../contracts";
import { createDraftRevisionUpdate } from "../lib/draft-document";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { grantMailboxAccess } from "./access";
import * as integrations from "./app-integrations";
import type { MailRequestContext } from "./auth";
import { attachEventInvitation } from "./calendar-invitations";
import { sha256Json } from "./canonical";
import { listConversationDraftSummaries } from "./conversation-draft-summaries";
import { mergeConversations } from "./conversations";
import { acceptDraftDocumentUpdate, lockDraftDocumentInTransaction, readDraftDocument } from "./draft-documents";
import { acquireDraftLease, getDraftLease, heartbeatDraftLease, releaseDraftLease } from "./draft-leases";
import { applyDraftTableAction } from "./draft-table-actions";
import * as uploads from "./draft-uploads";
import * as drafts from "./drafts";
import { createMailbox, updateMailbox } from "./mailboxes";

const suite = suiteFor("database", "nats", "valkey");
const at = "2026-11-08T12:00:00.000Z";
const refused = (result: Result<unknown>) => {
  expect(result.ok).toBeFalse();
  if (!result.ok) expect(result.error.code).toBe("DRAFT_ADOPTED");
};
const editable = (draft: DraftEditableContent): DraftEditableContent => ({
  senderIdentityId: draft.senderIdentityId,
  signatureTemplateId: draft.signatureTemplateId,
  quoteSource: draft.quoteSource,
  to: draft.to,
  cc: draft.cc,
  bcc: draft.bcc,
  subject: draft.subject,
  body: draft.body,
  format: draft.format,
  priority: draft.priority,
  requestDeliveryReceipt: draft.requestDeliveryReceipt,
  requestReadReceipt: draft.requestReadReceipt,
});

suite("Mail service-account suggestions", () => {
  let owner: MailRequestContext;
  let gustav: MailRequestContext;
  /** A second automated author: an account an app or automation writes with, not an agent. */
  let invoices: MailRequestContext;
  let invoicesAccountId: string;
  let delegated: MailRequestContext;
  let mailboxId: string;
  let mailboxShortId: string;
  let identityId: string;
  let secondIdentityId: string;
  let signatureId: string;
  let userId: string;
  let accountId: string;
  let delegatedAccountId: string;
  const grants: string[] = [];
  let messageSequence = 0;

  const conversation = async () => {
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status, plain_text)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${crypto.randomUUID()}@example.test>`}, 'Question', ${at},
        1, ${(++messageSequence).toString(16).padStart(64, "0")}, 'complete', 'Question') RETURNING id`;
    const [row] = await sql<{ id: string; short_id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, participant_summary, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Question', 'customer@example.test', ${at}) RETURNING id, short_id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${row!.id}::uuid, ${message!.id}::uuid, 0, 'headers')`;
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, email, normalized_email)
      VALUES (${message!.id}::uuid, 'from', 0, 'customer@example.test', 'customer@example.test')`;
    return { id: row!.id, shortId: row!.short_id, messageId: message!.id };
  };
  const input = (thread: Awaited<ReturnType<typeof conversation>>, body = "Suggested reply") => ({
    senderIdentityId: identityId,
    signatureTemplateId: null,
    quoteSource: null,
    conversationId: thread.id,
    sourceMessageId: thread.messageId,
    intent: "reply" as const,
    to: [{ address: "customer@example.test" }],
    cc: [],
    bcc: [],
    subject: "Re: Question",
    body,
    format: "plain" as const,
    priority: "normal" as const,
    requestDeliveryReceipt: false,
    requestReadReceipt: false,
  });
  const suggest = async (body = "Suggested reply") =>
    unwrap(
      await drafts.createDraft({
        context: gustav,
        mailboxId,
        input: input(await conversation(), body),
      }),
    );
  const save = (draft: MailDraft, context: MailRequestContext, patch: Partial<DraftEditableContent>) =>
    drafts.updateDraft({
      context,
      mailboxId,
      draftId: draft.id,
      expectedRevision: draft.revision,
      input: { ...editable(draft), ...patch },
    });
  const adoption = async (id: string) => {
    const [row] = await sql<{ adopted_at: Date | null }[]>`SELECT adopted_at FROM mail.drafts WHERE id = ${id}::uuid`;
    return row!.adopted_at?.toISOString() ?? null;
  };
  const attach = (draft: MailDraft, context = owner, filename = "notes.txt") =>
    uploads.uploadDraftAttachmentStream({
      context,
      mailboxId,
      draftId: draft.id,
      expectedRevision: draft.revision,
      filename,
      contentType: "text/plain",
      byteLength: 4,
      stream: Readable.from(Buffer.from("note")),
    });
  const capability = (context: MailRequestContext): CapabilityExecutionContext =>
    withAuthority({
      ...context,
      user: context.actor.kind === "user" ? context.actor.user : context.actor.delegatedUser,
      requestId: "draft-suggestions-test",
      origin: "assistant",
      target: { type: "mail.mailbox", id: mailboxShortId },
      locale: "en",
      signal: new AbortController().signal,
    });
  const publicDraftId = async (id: string) => {
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.drafts WHERE id = ${id}::uuid`;
    return row!.short_id;
  };

  beforeAll(async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`suggestion-${newShortId()}`}, 'local', 'user', 'Ada', 'ada@example.test') RETURNING id`;
    userId = person!.id;
    const user = await accounts.users.get({ id: userId });
    if (!user) throw new Error("Missing test user");
    owner = { actor: { kind: "user", user }, accessSubject: { type: "user", userId } };
    mailboxId = unwrap(await createMailbox(owner, { name: "Suggestion tests", description: "C3" })).id;
    unwrap(await updateMailbox({ context: owner, mailboxId, draftEditMode: "lock" }));
    const [mailbox] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    mailboxShortId = mailbox!.short_id;
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES ('Gustav', 'agent') RETURNING id`;
    accountId = account!.id;
    gustav = {
      actor: {
        kind: "service_account",
        serviceAccount: {
          id: accountId,
          name: "Gustav",
          owner: { kind: "organization" },
          access: "own",
          managedBy: null,
          status: "active",
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: at,
        },
        delegatedUser: null,
        scopes: ["mail:write"],
        credentialId: null,
        credentialExpiresAt: null,
      },
      accessSubject: { type: "service_account", serviceAccountId: accountId },
    };
    const personal = await serviceAccountCredentials.createUserApiToken({
      user,
      browserSignIn: await createTestBrowserSignIn(userId),
      name: "Personal suggestion control",
    });
    if (!personal.ok) throw new Error(personal.error.message);
    const authenticated = await serviceAccountCredentials.authenticateApiToken(personal.data.token);
    if (!authenticated?.delegatedUser) throw new Error("Missing issued personal credential");
    delegatedAccountId = authenticated.serviceAccount.id;
    if (gustav.actor.kind !== "service_account") throw new Error("Expected service account fixture");
    delegated = {
      actor: {
        kind: "service_account",
        serviceAccount: authenticated.serviceAccount,
        delegatedUser: authenticated.delegatedUser,
        ...signedInLimit(authenticated.credential),
        credentialId: authenticated.credential.id,
        credentialExpiresAt: authenticated.credential.expiresAt,
      },
      accessSubject: { type: "user", userId },
    };
    grants.push(unwrap(await grantMailboxAccess({ context: owner, mailboxId, principal: gustav.accessSubject, permission: "write" })).id);
    const [invoicesAccount] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES ('Rechnungseingang', 'standalone') RETURNING id`;
    invoicesAccountId = invoicesAccount!.id;
    invoices = {
      actor: {
        ...gustav.actor,
        serviceAccount: { ...gustav.actor.serviceAccount, id: invoicesAccountId, name: "Rechnungseingang", ...factsOfSort("standalone") },
      },
      accessSubject: { type: "service_account", serviceAccountId: invoicesAccountId },
    };
    grants.push(unwrap(await grantMailboxAccess({ context: owner, mailboxId, principal: invoices.accessSubject, permission: "write" })).id);
    for (const second of [false, true]) {
      const [sender] = await sql<{ id: string }[]>`INSERT INTO mail.sender_identities
        (short_id, mailbox_id, label, from_address, automation_policy, status)
        VALUES (${newShortId()}, ${mailboxId}::uuid, 'Sender', ${second ? "other@example.test" : "team@example.test"},
          'disabled', 'verified') RETURNING id`;
      if (second) secondIdentityId = sender!.id;
      else identityId = sender!.id;
    }
    const [signature] = await sql<{ id: string }[]>`INSERT INTO mail.compose_templates
      (short_id, mailbox_id, kind, scope, name, normalized_name, shortcut, body_template, created_by_actor_kind, created_by_actor_id)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'signature', 'mailbox', 'Regards', 'regards', 'sig',
        'Regards, Team', 'user', ${userId}::uuid) RETURNING id`;
    signatureId = signature!.id;
  });
  afterAll(async () => {
    const rows = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
    grants.push(...rows.map((row) => row.access_id));
    await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    for (const id of new Set(grants)) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id IN (${accountId}::uuid, ${delegatedAccountId}::uuid, ${invoicesAccountId}::uuid)`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("the retired-rule trigger permits Gustav suggestions through human takeover and still rejects retired drafts", async () => {
    const [trigger] = await sql<{ enabled: string; function_name: string }[]>`
      SELECT t.tgenabled AS enabled, p.proname AS function_name
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'mail.drafts'::regclass AND t.tgname = 'mail_rules_retired_draft'`;
    expect(trigger).toEqual({ enabled: "O", function_name: "reject_retired_reply_draft" });

    const thread = await conversation();
    const [sender] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.sender_identities WHERE id = ${identityId}::uuid`;
    const [source] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.message_contents WHERE id = ${thread.messageId}::uuid`;
    const create = mailCapabilities.actions["draft.create"];
    const created = unwrap(
      await create.run(
        create.input.parse({
          ...input(thread, "Gustav suggestion after rule retirement"),
          senderIdentityId: sender!.short_id,
          conversationId: thread.shortId,
          sourceMessageId: source!.short_id,
        }),
        { ...capability(gustav), idempotencyKey: crypto.randomUUID() },
      ),
    );
    const [row] = await sql<{ id: string }[]>`SELECT id FROM mail.drafts WHERE short_id = ${created.data.id}`;
    let draft = unwrap(await drafts.getDraft(owner, mailboxId, row!.id));
    const patch = async (context: MailRequestContext, body: string) => {
      const result = await mailCapabilities.actions["draft.patch"].run(
        {
          draftId: created.data.id,
          expectedRevision: draft.revision,
          patch: { body },
        },
        capability(context),
      );
      if (!result.ok) return result;
      return drafts.getDraft(owner, mailboxId, draft.id);
    };
    expect(draft.suggestion).toBeTrue();
    draft = unwrap(await patch(gustav, "Gustav revised suggestion"));
    expect(draft.body).toBe("Gustav revised suggestion");
    expect(draft.suggestion).toBeTrue();
    draft = unwrap(await patch(owner, "Person took over the suggestion"));
    expect(draft.body).toBe("Person took over the suggestion");
    expect(draft.suggestion).toBeFalse();
    expect(await adoption(draft.id)).not.toBeNull();
    const [stored] = await sql<{ origin: string; author_kind: string; last_editor_kind: string; delivery_class: string }[]>`
      SELECT origin, author_kind, last_editor_kind, delivery_class FROM mail.drafts WHERE id = ${draft.id}::uuid`;
    expect(stored).toEqual({ origin: "user", author_kind: "service_account", last_editor_kind: "user", delivery_class: "normal" });
    refused(await patch(gustav, "Automatic replacement after takeover"));

    for (const deliveryClass of ["normal", "automatic_reply"] as const) {
      for (const state of ["draft", "scheduled", "sending"] as const) {
        await expect(
          sql`INSERT INTO mail.drafts
            (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id, origin, delivery_class, state)
            VALUES (${newShortId()}, ${mailboxId}::uuid, ${identityId}::uuid, 'workflow', ${accountId}::uuid,
              'workflow', ${accountId}::uuid, 'workflow', ${deliveryClass}, ${state})`.execute(),
        ).rejects.toThrow("Automatic replies are retired");
      }
      // Historical sent drafts remain readable, but cannot be reopened by an update either.
      const [historical] = await sql<{ id: string }[]>`INSERT INTO mail.drafts
        (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id, origin, delivery_class, state)
        VALUES (${newShortId()}, ${mailboxId}::uuid, ${identityId}::uuid, 'workflow', ${accountId}::uuid,
          'workflow', ${accountId}::uuid, 'workflow', ${deliveryClass}, 'sent') RETURNING id`;
      for (const state of ["draft", "scheduled", "sending"] as const) {
        await expect(sql`UPDATE mail.drafts SET state = ${state} WHERE id = ${historical!.id}::uuid`.execute()).rejects.toThrow(
          "Automatic replies are retired",
        );
      }
    }
  });

  test("human creation is adopted; opening and leasing a suggestion are not edits", async () => {
    const human = unwrap(await drafts.createDraft({ context: owner, mailboxId, input: input(await conversation()) }));
    expect(human.suggestion).toBeFalse();
    expect(await adoption(human.id)).not.toBeNull();
    // A person's own draft stays open to Gustav, which changes it only on request; only adopted suggestions close.
    unwrap(await save(human, gustav, { body: "Changed on request" }));
    const draft = await suggest();
    expect(unwrap(await getDraftLease({ context: owner, mailboxId, draftId: draft.id }))).toBeNull();
    unwrap(await drafts.getDraft(owner, mailboxId, draft.id));
    expect(unwrap(await getDraftLease({ context: owner, mailboxId, draftId: draft.id }))).toBeNull();
    const lease = unwrap(await acquireDraftLease({ context: owner, mailboxId, draftId: draft.id }));
    unwrap(await releaseDraftLease({ context: owner, mailboxId, draftId: draft.id, token: lease.token }));
    expect(unwrap(await drafts.getDraft(owner, mailboxId, draft.id)).suggestion).toBeTrue();
    expect(await adoption(draft.id)).toBeNull();
  });

  test("delegated creation continues the sole untouched suggestion without changing it", async () => {
    const thread = await conversation();
    const suggestion = unwrap(await drafts.createDraft({ context: gustav, mailboxId, input: input(thread) }));
    const continued = unwrap(await drafts.createDraft({ context: delegated, mailboxId, input: input(thread, "Person's own text") }));
    expect(continued.id).toBe(suggestion.id);
    expect(continued.suggestion).toBeTrue();
    expect(continued.body).toBe(suggestion.body);
    expect(await adoption(continued.id)).toBeNull();
  });

  test("a person has the same drafts in the browser and with a key: a repeated request, the lease, and nothing without access", async () => {
    const create = async (context: MailRequestContext, key: string, thread: Awaited<ReturnType<typeof conversation>>) => {
      const origin = { kind: "compose" as const, input: input(thread) };
      return drafts.materializeDraftSeed({
        context,
        mailboxId,
        input: { idempotencyKey: key, origin, draft: editableInput(origin.input) },
      });
    };
    for (const [first, second] of [
      [owner, delegated],
      [delegated, owner],
    ] as const) {
      const [thread, key] = [await conversation(), crypto.randomUUID()];
      const draft = unwrap(await create(first, key, thread));
      expect(unwrap(await create(second, key, thread)).id).toBe(draft.id);
      // At the same moment they wait for each other.
      const [other, otherKey] = [await conversation(), crypto.randomUUID()];
      const together = await Promise.all([create(first, otherKey, other), create(second, otherKey, other)]);
      expect(new Set(together.map((result) => unwrap(result).id)).size).toBe(1);
      // The same key of somebody else is another request.
      expect(unwrap(await create(gustav, key, await conversation())).id).not.toBe(draft.id);

      const lease = { mailboxId, draftId: draft.id };
      const { token } = unwrap(await acquireDraftLease({ context: first, ...lease }));
      expect(unwrap(await acquireDraftLease({ context: second, ...lease })).token).toBe(token);
      expect((await acquireDraftLease({ context: gustav, ...lease })).ok).toBeFalse();
      const holderFor = async (context: MailRequestContext) => {
        const current = unwrap(await getDraftLease({ context, ...lease }));
        return current && { id: current.holder.id, own: current.own };
      };
      const idOf = ({ actor }: MailRequestContext) => (actor.kind === "user" ? actor.user.id : actor.serviceAccount.id);
      for (const [context, own] of [
        [first, true],
        [second, true],
        [gustav, false],
      ] as const)
        expect(await holderFor(context)).toEqual({ id: idOf(first), own });
      // Taking over makes the other one the holder, and the first has to ask again. Asking shares the lease.
      const taken = unwrap(await acquireDraftLease({ context: second, ...lease, takeover: true }));
      expect(taken).toMatchObject({ own: true, holder: { id: idOf(second) } });
      expect(taken.token).not.toBe(token);
      expect(await holderFor(first)).toEqual({ id: idOf(second), own: true });
      expect(await heartbeatDraftLease({ context: first, ...lease, token })).toMatchObject({
        ok: false,
        error: { code: "DRAFT_LEASE_NOT_OWNED" },
      });
      expect(unwrap(await acquireDraftLease({ context: first, ...lease })).token).toBe(taken.token);
      unwrap(await save(draft, second, { body: "Continued" }));
      unwrap(await releaseDraftLease({ context: second, ...lease, token: taken.token }));

      // Input that one of them could not save is there for both, and named as somebody else's for the agent.
      await drafts.__test.storeRecoveryCopy({
        db: sql,
        draftId: draft.id,
        baseRevision: draft.revision,
        content: editable({ ...draft, body: "Refused input" }),
        actor:
          first === owner ? { kind: "user", userId } : { kind: "service_account", serviceAccountId: idOf(first), delegatedUserId: userId },
        refusedDeviceInput: true,
      });
      const copiesFor = async (context: MailRequestContext) =>
        unwrap(await drafts.listDraftRecoveryCopies({ context, ...lease })).map((copy) => copy.own);
      expect([await copiesFor(first), await copiesFor(second), await copiesFor(gustav)]).toEqual([[true], [true], [false]]);

      // Whose the draft is gives no right: without write access, neither of them gets it for the repeated request.
      await sql`UPDATE auth.access SET permission = 'read' WHERE user_id = ${userId}::uuid`;
      try {
        for (const context of [first, second]) {
          expect((await create(context, key, thread)).ok).toBeFalse();
          expect((await acquireDraftLease({ context, ...lease })).ok).toBeFalse();
        }
      } finally {
        await sql`UPDATE auth.access SET permission = 'admin' WHERE user_id = ${userId}::uuid`;
      }
    }
  });

  test("GET draft and conversation drafts expose suggestion; REST PUT adopts", async () => {
    const draft = await suggest();
    const id = await publicDraftId(draft.id);
    const [thread] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.conversations WHERE id = ${draft.conversationId}::uuid`;
    if (owner.actor.kind !== "user") throw new Error("Expected human fixture");
    const token = spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({
      kind: "user",
      payload: {},
      user: owner.actor.user,
      scopes: ["read", "write"],
    });
    const headers = { authorization: "Bearer suggestion-test", "content-type": "application/json" };
    try {
      const read = await app.request(`/mailboxes/${mailboxShortId}/drafts/${id}`, { headers });
      expect(read.status).toBe(200);
      const shown = draftSchema.parse(await read.json());
      expect(shown.suggestion).toBeTrue();
      const list = await app.request(`/mailboxes/${mailboxShortId}/conversations/${thread!.short_id}/drafts`, { headers });
      expect(list.status).toBe(200);
      expect(await list.json()).toMatchObject([{ id, suggestion: true }]);
      const saved = await app.request(`/mailboxes/${mailboxShortId}/drafts/${id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ expectedRevision: shown.revision, draft: { ...editable(shown), body: "REST edit" } }),
      });
      expect(saved.status).toBe(200);
      expect(draftSchema.parse(await saved.json()).suggestion).toBeFalse();
      const refreshed = await app.request(`/mailboxes/${mailboxShortId}/conversations/${thread!.short_id}/drafts`, { headers });
      expect(await refreshed.json()).toMatchObject([{ id, suggestion: false }]);
    } finally {
      token.mockRestore();
    }
  });

  test("another automated author skips the occupied reply box and adoption keeps its original author", async () => {
    const thread = await conversation();
    const fromGustav = unwrap(await drafts.createDraft({ context: gustav, mailboxId, input: input(thread, "From Gustav") }));
    const skipped = unwrap(await drafts.createDraft({ context: invoices, mailboxId, input: input(thread, "From invoices") }));
    expect(skipped.id).toBe(fromGustav.id);
    expect(skipped.creationOutcome).toBe("suggestion_skipped");
    expect([skipped.body, skipped.suggestedBy]).toEqual(["From Gustav", "Gustav"]);
    expect(unwrap(await drafts.listConversationDrafts({ context: owner, mailboxId, conversationId: thread.id }))).toHaveLength(1);
    const adopted = unwrap(await save(fromGustav, owner, { body: "Ada's reply" }));
    expect([adopted.suggestion, adopted.suggestedBy]).toEqual([false, null]);
    refused(await save(adopted, invoices, { body: "Must not override" }));
    expect(unwrap(await drafts.createDraft({ context: invoices, mailboxId, input: input(thread) })).creationOutcome).toBe(
      "suggestion_skipped",
    );
  });

  for (const mode of ["lock", "shared"] as const)
    test(`an unchanged human save does not adopt; Gustav can revise an untouched suggestion (${mode})`, async () => {
      let draft = await suggest();
      await sql`UPDATE mail.drafts SET edit_mode = ${mode} WHERE id = ${draft.id}::uuid`;
      draft = unwrap(await save(draft, owner, {}));
      expect(draft.suggestion).toBeTrue();
      draft = unwrap(await save(draft, gustav, { body: "Revised suggestion" }));
      expect(draft.suggestion).toBeTrue();
      expect(draft.createdBy.kind).toBe("service_account");
      expect(await adoption(draft.id)).toBeNull();
    });

  const changes: [string, () => Partial<DraftEditableContent>][] = [
    ["body", () => ({ body: "Human body" })],
    ["subject", () => ({ subject: "Human subject" })],
    ["To", () => ({ to: [{ address: "new@example.test" }] })],
    ["Cc", () => ({ cc: [{ address: "copy@example.test" }] })],
    ["Bcc", () => ({ bcc: [{ address: "private@example.test" }] })],
    ["sender", () => ({ senderIdentityId: secondIdentityId })],
    ["signature", () => ({ signatureTemplateId: signatureId })],
    ["format", () => ({ format: "markdown" })],
    ["priority", () => ({ priority: "high" })],
    ["receipt", () => ({ requestReadReceipt: true })],
  ];
  for (const [field, patch] of changes)
    test(`human ${field} changes adopt permanently and reject automatic replacement`, async () => {
      let draft = unwrap(await save(await suggest(), owner, patch()));
      expect(draft.suggestion).toBeFalse();
      const first = await adoption(draft.id);
      expect(first).not.toBeNull();
      refused(await save(draft, gustav, { body: "Must not replace" }));
      draft = unwrap(await save(draft, delegated, { body: "Requested in chat" }));
      expect(draft.createdBy.kind).toBe("service_account");
      expect(draft.lastEditedBy.kind).toBe("service_account");
      expect(draft.suggestion).toBeFalse();
      expect(await adoption(draft.id)).toBe(first);
    });

  for (const mode of ["lock", "shared"] as const) {
    test(`delegated first content edits adopt in ${mode} mode`, async () => {
      for (const [, patch] of changes) {
        let draft = await suggest();
        await sql`UPDATE mail.drafts SET edit_mode = ${mode} WHERE id = ${draft.id}::uuid`;
        expect(await adoption(draft.id)).toBeNull();
        draft = unwrap(await save(draft, delegated, {}));
        expect(draft.suggestion).toBeTrue();
        draft = unwrap(await save(draft, delegated, patch()));
        expect(draft.suggestion).toBeFalse();
        expect(await adoption(draft.id)).not.toBeNull();
        refused(await save(draft, gustav, { body: "Automatic replacement" }));
      }
    });

    test(`delegated first attachment add and removal adopt in ${mode} mode`, async () => {
      const suggestion = async () => {
        const draft = await suggest();
        await sql`UPDATE mail.drafts SET edit_mode = ${mode} WHERE id = ${draft.id}::uuid`;
        return draft;
      };
      const added = unwrap(await attach(await suggestion(), delegated));
      expect(added.suggestion).toBeFalse();
      expect(await adoption(added.id)).not.toBeNull();
      refused(await save(added, gustav, { body: "Automatic replacement" }));
      const untouched = unwrap(await attach(await suggestion(), gustav));
      expect(untouched.suggestion).toBeTrue();
      expect(await adoption(untouched.id)).toBeNull();
      const removed = unwrap(
        await drafts.removeDraftAttachment({
          context: delegated,
          mailboxId,
          draftId: untouched.id,
          attachmentId: untouched.attachments[0]!.id,
          expectedRevision: untouched.revision,
        }),
      );
      expect(removed.suggestion).toBeFalse();
      expect(await adoption(removed.id)).not.toBeNull();
      refused(await attach(removed, gustav));
    });
  }

  for (const editor of ["person", "delegated"] as const)
    test(`human patch uses the same adoption guard and capability errors remain normal errors (${editor})`, async () => {
      const human = editor === "person" ? owner : delegated;
      const draft = await suggest();
      const id = await publicDraftId(draft.id);
      const patch = mailCapabilities.actions!["draft.patch"]!;
      unwrap(await patch.run({ draftId: id, expectedRevision: draft.revision, patch: { subject: "Human patch" } }, capability(human)));
      const current = unwrap(await drafts.getDraft(owner, mailboxId, draft.id));
      expect(current.suggestion).toBeFalse();
      const result = await patch.run(
        { draftId: id, expectedRevision: current.revision, patch: { body: "Automatic patch" } },
        capability(gustav),
      );
      refused(result);
    });

  test("attachment add and removal adopt and reject autonomous changes, including an upload started before adoption", async () => {
    let added = unwrap(await attach(await suggest()));
    expect(added.suggestion).toBeFalse();
    refused(await attach(added, gustav));
    refused(
      await drafts.removeDraftAttachment({
        context: gustav,
        mailboxId,
        draftId: added.id,
        attachmentId: added.attachments[0]!.id,
        expectedRevision: added.revision,
      }),
    );
    let untouched = unwrap(await attach(await suggest(), gustav));
    expect(untouched.suggestion).toBeTrue();
    const pending = unwrap(
      await uploads.createDraftAttachmentUpload({
        context: gustav,
        mailboxId,
        draftId: untouched.id,
        input: { filename: "pending.txt", contentType: "text/plain", byteLength: 0 },
      }),
    );
    untouched = unwrap(
      await drafts.removeDraftAttachment({
        context: owner,
        mailboxId,
        draftId: untouched.id,
        attachmentId: untouched.attachments[0]!.id,
        expectedRevision: untouched.revision,
      }),
    );
    expect(untouched.suggestion).toBeFalse();
    refused(
      await uploads.finalizeDraftAttachmentUpload({
        context: gustav,
        mailboxId,
        draftId: untouched.id,
        uploadId: pending.id,
        expectedRevision: untouched.revision,
      }),
    );
    added = unwrap(await drafts.getDraft(owner, mailboxId, added.id));
    expect(added.attachments).toHaveLength(1);
  });

  for (const editor of ["person", "delegated"] as const)
    test(`recovery restoration adopts under the draft lock (${editor})`, async () => {
      const human = editor === "person" ? owner : delegated;
      const draft = await suggest();
      const content = { ...editable(draft), body: "Recovered human text" };
      const [copy] = await sql<{ id: string }[]>`INSERT INTO mail.draft_recovery_copies
      (draft_id, base_revision, content, content_hash, creator_kind, creator_id)
      VALUES (${draft.id}::uuid, ${draft.revision}, ${content}::jsonb, ${await sha256Json(content)}, 'user', ${userId}::uuid) RETURNING id`;
      const lease = unwrap(await acquireDraftLease({ context: human, mailboxId, draftId: draft.id }));
      try {
        const restored = unwrap(
          await drafts.restoreDraftRecoveryCopy({
            context: human,
            mailboxId,
            draftId: draft.id,
            expectedRevision: draft.revision,
            recoveryCopyId: copy!.id,
            leaseToken: lease.token,
          }),
        );
        expect(restored.body).toBe(content.body);
        expect(restored.suggestion).toBeFalse();
      } finally {
        unwrap(await releaseDraftLease({ context: human, mailboxId, draftId: draft.id, token: lease.token }));
      }
    });

  for (const mode of ["lock", "shared"] as const)
    test(`delegated attachment-only recovery adopts in ${mode} mode`, async () => {
      const draft = unwrap(await attach(await suggest(), gustav));
      await sql`UPDATE mail.drafts SET edit_mode = ${mode} WHERE id = ${draft.id}::uuid`;
      if (mode === "shared") unwrap(await readDraftDocument({ context: delegated, mailboxId, draftId: draft.id }));
      const content = editable(draft);
      const [copy] = await sql<{ id: string }[]>`INSERT INTO mail.draft_recovery_copies
        (draft_id, base_revision, content, content_hash, creator_kind, creator_id, has_attachment_snapshot)
        VALUES (${draft.id}::uuid, ${draft.revision}, ${content}::jsonb, ${await sha256Json(content)},
          'user', ${userId}::uuid, true) RETURNING id`;
      const lease = mode === "lock" ? unwrap(await acquireDraftLease({ context: delegated, mailboxId, draftId: draft.id })) : null;
      let restored: MailDraft;
      try {
        restored = unwrap(
          await drafts.restoreDraftRecoveryCopy({
            context: delegated,
            mailboxId,
            draftId: draft.id,
            expectedRevision: draft.revision,
            recoveryCopyId: copy!.id,
            leaseToken: lease?.token,
          }),
        );
        expect(restored.body).toBe(draft.body);
        expect(restored.attachments).toHaveLength(0);
        expect(restored.suggestion).toBeFalse();
        expect(await adoption(draft.id)).not.toBeNull();
      } finally {
        if (lease) unwrap(await releaseDraftLease({ context: delegated, mailboxId, draftId: draft.id, token: lease.token }));
      }
      refused(await save(restored, gustav, { body: "Automatic replacement" }));
    });

  for (const editor of ["person", "delegated"] as const)
    test(`calendar invitation attachments adopt through the composer path (${editor})`, async () => {
      const human = editor === "person" ? owner : delegated;
      const draft = await suggest();
      const deliveryId = crypto.randomUUID();
      const prepare = spyOn(integrations, "prepareEventInvitation").mockResolvedValue({
        ok: true,
        data: {
          deliveryId,
          itemId: "Event1",
          mailboxId: mailboxShortId,
          draftId: await publicDraftId(draft.id),
          sequence: 0,
          filename: "invitation.ics",
          contentType: "text/calendar; method=REQUEST",
          calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        },
      });
      const commit = spyOn(integrations, "commitEventInvitation").mockResolvedValue({
        ok: true,
        data: {
          deliveryId,
          itemId: "Event1",
          draftId: await publicDraftId(draft.id),
          state: "drafted",
        },
      });
      try {
        const saved = unwrap(
          await attachEventInvitation({
            context: human,
            mailboxId,
            draftId: draft.id,
            itemId: "Event1",
            idempotencyKey: crypto.randomUUID(),
            request: {},
          }),
        );
        expect(saved.suggestion).toBeFalse();
        expect(saved.attachments).toHaveLength(1);
      } finally {
        prepare.mockRestore();
        commit.mockRestore();
      }
    });

  test("tries under one key attach one invitation, also at the same time, and the answer tells a used key from a changed draft", async () => {
    const draft = await suggest();
    const draftId = await publicDraftId(draft.id);
    // Spaces gives the same invitation back under the same key, and another one under another key
    const prepare = spyOn(integrations, "prepareEventInvitation").mockImplementation(async (_input, _request, key) => ({
      ok: true,
      data: {
        deliveryId: key,
        itemId: "Event1",
        mailboxId: mailboxShortId,
        draftId,
        sequence: 0,
        filename: "invitation.ics",
        contentType: "text/calendar; method=REQUEST",
        calendar: `BEGIN:VCALENDAR\r\nX-KEY:${key}\r\nEND:VCALENDAR\r\n`,
      },
    }));
    const commit = spyOn(integrations, "commitEventInvitation").mockImplementation(async ({ deliveryId }) => ({
      ok: true,
      data: { deliveryId, itemId: "Event1", draftId, state: "drafted" },
    }));
    const key = crypto.randomUUID();
    const attach = () =>
      attachEventInvitation({ context: owner, mailboxId, draftId: draft.id, itemId: "Event1", idempotencyKey: key, request: {} });
    try {
      const together = await Promise.all([attach(), attach(), attach()]);
      expect(together.some((result) => result.ok)).toBeTrue();
      for (const result of together) if (!result.ok) expect(result.error).toMatchObject({ code: "CONFLICT", status: 409 });
      expect(unwrap(await attach()).attachments).toHaveLength(1);
      for (const code of ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_UNCERTAIN", "IDEMPOTENCY_IN_PROGRESS", "CONFLICT", "SPACES_ONLY"]) {
        prepare.mockResolvedValueOnce({ ok: false, code, message: "No", status: 409 });
        const result = await attach();
        expect(result.ok).toBeFalse();
        if (!result.ok) expect(result.error).toMatchObject({ code: code === "SPACES_ONLY" ? "CONFLICT" : code, status: 409 });
      }
      expect(unwrap(await drafts.getDraft(owner, mailboxId, draft.id)).attachments).toHaveLength(1);
    } finally {
      prepare.mockRestore();
      commit.mockRestore();
    }
  });

  test("concurrent create keys return one suggestion and retries retain their draft after adoption", async () => {
    const thread = await conversation();
    const origin = { kind: "compose" as const, input: input(thread) };
    const request = (key: string) => ({ idempotencyKey: key, origin, draft: editableInput(origin.input) });
    const keys = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const results = await Promise.all(keys.map((key) => drafts.materializeDraftSeed({ context: gustav, mailboxId, input: request(key) })));
    const draftsCreated = results.map(unwrap);
    expect(new Set(draftsCreated.map((draft) => draft.id)).size).toBe(1);
    const first = draftsCreated[0]!;
    const listed = unwrap(await drafts.listConversationDrafts({ context: owner, mailboxId, conversationId: thread.id }));
    expect(listed).toHaveLength(1);
    expect(listed[0]!.suggestion).toBeTrue();
    expect(unwrap(await drafts.getDraft(owner, mailboxId, first.id)).suggestion).toBeTrue();
    unwrap(await save(first, owner, { body: "Adopted content" }));
    const second = unwrap(await drafts.materializeDraftSeed({ context: gustav, mailboxId, input: request(crypto.randomUUID()) }));
    expect(second.id).toBe(first.id);
    expect(second.creationOutcome).toBe("suggestion_skipped");
    for (const key of keys) {
      const retry = unwrap(await drafts.materializeDraftSeed({ context: gustav, mailboxId, input: request(key) }));
      expect(retry.id).toBe(first.id);
      expect(retry.body).toBe("Adopted content");
    }
    const conflicting = await drafts.materializeDraftSeed({
      context: gustav,
      mailboxId,
      input: { ...request(keys[1]!), origin: { ...origin, input: { ...origin.input, body: "Different request" } } },
    });
    expect(conflicting.ok).toBeFalse();
    expect(
      unwrap(await drafts.listConversationDrafts({ context: owner, mailboxId, conversationId: thread.id }))
        .map((draft) => draft.suggestion)
        .sort(),
    ).toEqual([false]);
    const [stored] = await sql<
      { origin: string; author_kind: string }[]
    >`SELECT origin, author_kind FROM mail.drafts WHERE id = ${second.id}::uuid`;
    expect(stored).toEqual({ origin: "user", author_kind: "service_account" });
  });

  test("an earlier cross-author creation key skips the occupied reply box", async () => {
    const thread = await conversation();
    const fromGustav = unwrap(await drafts.createDraft({ context: gustav, mailboxId, input: input(thread, "From Gustav") }));
    const origin = { kind: "compose" as const, input: input(thread, "From invoices") };
    const key = crypto.randomUUID();
    const request = { idempotencyKey: key, origin, draft: editableInput(origin.input) };
    await sql`INSERT INTO mail.draft_suggestion_requests (mailbox_id, service_account_id, idempotency_key, request_hash, draft_id)
      VALUES (${mailboxId}::uuid, ${invoicesAccountId}::uuid, ${key}::uuid, ${await sha256Json(origin)}, ${fromGustav.id}::uuid)`;
    const skipped = unwrap(await drafts.materializeDraftSeed({ context: invoices, mailboxId, input: request }));
    expect(skipped.id).toBe(fromGustav.id);
    expect(skipped.creationOutcome).toBe("suggestion_skipped");
    expect(skipped.body).toBe("From Gustav");
  });

  test("a pending send keeps its suggestion slot so undo can restore the draft", async () => {
    const thread = await conversation();
    const request = { context: gustav, mailboxId, input: input(thread) };
    const draft = unwrap(await drafts.createDraft(request));
    await sql`UPDATE mail.drafts SET state = 'scheduled' WHERE id = ${draft.id}::uuid`;
    const repeated = unwrap(await drafts.createDraft(request));
    expect(repeated.id).toBe(draft.id);
    expect(repeated.state).toBe("scheduled");
    expect(await adoption(draft.id)).toBeNull();
    // Undo restores the original draft without colliding with a newer suggestion.
    await sql`UPDATE mail.drafts SET state = 'draft' WHERE id = ${draft.id}::uuid`;
    expect(unwrap(await drafts.listConversationDrafts({ context: owner, mailboxId, conversationId: thread.id }))).toHaveLength(1);
  });

  test("merging conversations preserves both suggestions and returns a recoverable conflict", async () => {
    const first = await suggest();
    const second = await suggest();
    // Pending sends also reserve their suggestion slot until Undo is no longer possible.
    await sql`UPDATE mail.drafts SET state = 'scheduled' WHERE id = ${second.id}::uuid`;
    const revisions = await sql<{ id: string; revision: number }[]>`SELECT id, revision FROM mail.conversations
      WHERE id IN (${first.conversationId}::uuid, ${second.conversationId}::uuid)`;
    const merged = await mergeConversations({
      context: owner,
      mailboxId,
      targetConversationId: first.conversationId!,
      input: {
        sourceConversationId: second.conversationId!,
        expectedTargetRevision: Number(revisions.find((row) => row.id === first.conversationId)!.revision),
        expectedSourceRevision: Number(revisions.find((row) => row.id === second.conversationId)!.revision),
        confirm: true,
      },
    });
    expect(merged.ok).toBeFalse();
    if (!merged.ok) {
      expect(merged.error.code).toBe("DRAFT_SUGGESTION_CONFLICT");
      expect(merged.error.status).toBe(409);
    }
    for (const original of [first, second]) {
      const retained = unwrap(await drafts.getDraft(owner, mailboxId, original.id));
      expect(retained.conversationId).toBe(original.conversationId);
      expect(retained.body).toBe(original.body);
      expect(retained.suggestion).toBeTrue();
      expect(
        unwrap(await drafts.listConversationDrafts({ context: owner, mailboxId, conversationId: original.conversationId! })),
      ).toHaveLength(original.id === first.id ? 1 : 0);
      const [conversation] = await sql<{ id: string }[]>`SELECT id FROM mail.conversations WHERE id = ${original.conversationId}::uuid`;
      expect(conversation?.id).toBe(original.conversationId!);
    }
  });

  test("service-account offline recovery saves a recovery copy on the existing reply draft", async () => {
    const draft = await suggest();
    await sql`UPDATE mail.drafts SET edit_mode = 'shared' WHERE id = ${draft.id}::uuid`;
    const initial = unwrap(await readDraftDocument({ context: owner, mailboxId, draftId: draft.id }));
    const update = await createDraftRevisionUpdate(
      initial.fresh.state,
      { ...initial.fresh.content, body: "Offline recovered content" },
      { deadline: Date.now() + 10_000 },
    );
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, initial.fresh.state);
      Y.applyUpdate(doc, update);
      unwrap(await drafts.discardDraft({ context: owner, mailboxId, draftId: draft.id, expectedRevision: draft.revision }));
      const thread = { id: draft.conversationId!, shortId: "unused", messageId: draft.sourceMessageId! };
      const newer = unwrap(await drafts.createDraft({ context: gustav, mailboxId, input: input(thread, "New suggestion") }));
      const recovery = {
        context: gustav,
        mailboxId,
        draftId: draft.id,
        generation: initial.generation,
        clientId: crypto.randomUUID(),
        state: Y.encodeStateAsUpdate(doc),
      };
      const recovered = unwrap(await drafts.recoverDraftDocumentRest(recovery));
      // The newer reply holds the slot: the input is kept as its recovery copy, not as a new draft.
      expect(recovered.status).toBe("kept");
      if (recovered.status !== "kept") throw new Error("Expected a recovery copy on the newer reply");
      expect(recovered.draft.id).toBe(newer.id);
      const copies = unwrap(await drafts.listDraftRecoveryCopies({ context: owner, mailboxId, draftId: newer.id }));
      expect(copies.some((copy) => copy.content.body === "Offline recovered content")).toBeTrue();
      expect(unwrap(await drafts.getDraft(owner, mailboxId, newer.id)).body).toBe("New suggestion");
      const retry = unwrap(await drafts.recoverDraftDocumentRest(recovery));
      expect(retry.status).toBe("kept");
      if (retry.status === "kept") expect(retry.draft.id).toBe(recovered.draft.id);
    } finally {
      doc.destroy();
    }
  });

  test("a second capability creation rejects supplied content and leaves the suggestion unchanged", async () => {
    const thread = await conversation();
    const [sender] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.sender_identities WHERE id = ${identityId}::uuid`;
    const [source] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.message_contents WHERE id = ${thread.messageId}::uuid`;
    const action = mailCapabilities.actions["draft.create"];
    const create = (body: string, filename: string, idempotencyKey: string) =>
      action.run(
        action.input.parse({
          senderIdentityId: sender!.short_id,
          signatureTemplateId: null,
          conversationId: thread.shortId,
          sourceMessageId: source!.short_id,
          intent: "reply",
          body,
          attachments: [{ filename, contentType: "text/plain", base64: Buffer.from(filename).toString("base64") }],
        }),
        { ...capability(gustav), idempotencyKey },
      );
    const first = unwrap(await create("Original", "first.txt", "original-attachment"));
    const second = await create("Different", "second.txt", "duplicate-attachment");
    expect(second).toMatchObject({ ok: false, error: { code: "DRAFT_REPLY_BOX_OCCUPIED", status: 409 } });
    if (!second.ok) expect(second.error.message).toContain(first.data.id);
    expect(first.data.attachments.map((attachment) => attachment.filename)).toEqual(["first.txt"]);
    const [stored] = await sql<{ id: string }[]>`SELECT id FROM mail.drafts WHERE short_id = ${first.data.id}`;
    const adopted = unwrap(await save(unwrap(await drafts.getDraft(owner, mailboxId, stored!.id)), owner, { body: "Adopted" }));
    const retry = await create("Different", "second.txt", "duplicate-attachment");
    expect(retry).toMatchObject({ ok: false, error: { code: "DRAFT_REPLY_BOX_OCCUPIED", status: 409 } });
    expect(unwrap(await create("Original", "first.txt", "original-attachment")).data.id).toBe(first.data.id);
    expect(unwrap(await drafts.getDraft(owner, mailboxId, adopted.id)).body).toBe("Adopted");
  });

  test("a capability reply without recipients or subject derives them like the reply action; explicit ones win", async () => {
    const [sender] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.sender_identities WHERE id = ${identityId}::uuid`;
    const action = mailCapabilities.actions["draft.create"];
    const reply = async (extra: Record<string, unknown> = {}) => {
      const thread = await conversation();
      const [source] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.message_contents WHERE id = ${thread.messageId}::uuid`;
      const parsed = action.input.parse({
        senderIdentityId: sender!.short_id,
        signatureTemplateId: null,
        intent: "reply",
        conversationId: thread.shortId,
        sourceMessageId: source!.short_id,
        body: "We received your request.",
        ...extra,
      });
      const context = { ...capability(gustav), idempotencyKey: crypto.randomUUID() };
      const review = unwrap(await action.review!(parsed, context));
      const created = unwrap(await action.run(parsed, context));
      const [row] = await sql<{ id: string }[]>`SELECT id FROM mail.drafts WHERE short_id = ${created.data.id}`;
      return { thread, review, draft: unwrap(await drafts.getDraft(owner, mailboxId, row!.id)) };
    };

    // The shipped mail-automation template creates exactly this draft: a reply with only a body.
    const derived = await reply();
    expect(derived.draft.to.map((address) => address.address)).toEqual(["customer@example.test"]);
    expect(derived.draft.subject).toBe("Re: Question");
    expect([derived.draft.intent, derived.draft.conversationId, derived.draft.sourceMessageId]).toEqual([
      "reply",
      derived.thread.id,
      derived.thread.messageId,
    ]);
    // The approval shows the same recipients and subject that the draft receives.
    expect(JSON.stringify(derived.review)).toContain("customer@example.test");
    expect(JSON.stringify(derived.review)).toContain("Re: Question");

    const explicit = await reply({ to: [{ address: "orders@example.test" }], subject: "Your order" });
    expect(explicit.draft.to.map((address) => address.address)).toEqual(["orders@example.test"]);
    expect(explicit.draft.subject).toBe("Your order");
  });

  test("a Code suggestion names the Code by the platform label, never by its account key", async () => {
    const accounts = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, title) VALUES
      (${`code:mail.mailbox:${mailboxShortId}`}, 'code', 'Suggestion tests'),
      (${`code:mail.mailbox:${newShortId()}`}, 'code', 'Private other mailbox') RETURNING id`;
    try {
      const labels = [];
      for (const account of accounts) {
        const draft = await suggest(`Suggestion from ${account.id}`);
        await sql`UPDATE mail.drafts SET author_id = ${account.id}::uuid, last_editor_id = ${account.id}::uuid WHERE id = ${draft.id}::uuid`;
        const read = (context: MailRequestContext) => drafts.getDraft(context, mailboxId, draft.id);
        const summaries = unwrap(
          await listConversationDraftSummaries({ context: owner, mailboxId, conversationIds: [draft.conversationId!] }),
        );
        labels.push({
          en: unwrap(await read(owner)),
          de: unwrap(await read({ ...owner, locale: "de" })),
          row: summaries.get(draft.conversationId!),
        });
      }
      const [own, other] = labels;
      expect([own!.en.suggestedBy, own!.en.lastEditedByDisplayName, own!.row?.suggestedBy]).toEqual([
        "Code of Suggestion tests",
        "Code of Suggestion tests",
        "Code of Suggestion tests",
      ]);
      expect(own!.de.suggestedBy).toBe("Code von Suggestion tests");
      // Another owner's title stays hidden behind the neutral type label.
      for (const shown of [
        other!.en.suggestedBy,
        other!.de.suggestedBy,
        other!.row?.suggestedBy,
        ...(other!.row?.editors ?? []).map((editor) => editor.displayName),
      ]) {
        expect(shown).toBeString();
        expect(shown).not.toContain("code:");
        expect(shown).not.toContain("Private other mailbox");
      }
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${accounts[0]!.id}::uuid, ${accounts[1]!.id}::uuid)`;
    }
  });

  const editableInput = (value: ReturnType<typeof input>) => editable(value);

  for (const editor of ["person", "delegated"] as const)
    test(`shared admission adopts; service projection alone and no-op human input do not adopt (${editor})`, async () => {
      const human = editor === "person" ? owner : delegated;
      const draft = await suggest();
      await sql`UPDATE mail.drafts SET edit_mode = 'shared' WHERE id = ${draft.id}::uuid`;
      const initial = unwrap(await readDraftDocument({ context: human, mailboxId, draftId: draft.id }));
      expect(await adoption(draft.id)).toBeNull();
      const noOp = await acceptDraftDocumentUpdate({
        context: human,
        mailboxId,
        draftId: draft.id,
        generation: initial.generation,
        baseCursor: initial.fresh.cursor,
        update: new Uint8Array([0, 0]),
      });
      unwrap(noOp);
      expect(await adoption(draft.id)).toBeNull();
      const current = unwrap(await readDraftDocument({ context: human, mailboxId, draftId: draft.id }));
      const update = await createDraftRevisionUpdate(
        current.fresh.state,
        { ...current.fresh.content, subject: "Human shared subject" },
        { deadline: Date.now() + 10_000 },
      );
      const accepted = unwrap(
        await acceptDraftDocumentUpdate({
          context: human,
          mailboxId,
          draftId: draft.id,
          generation: current.generation,
          baseCursor: current.fresh.cursor,
          update,
        }),
      );
      expect(accepted.status).toBe("accepted");
      expect(await adoption(draft.id)).not.toBeNull();
      const saved = unwrap(await drafts.getDraft(owner, mailboxId, draft.id));
      refused(await save(saved, gustav, { body: "Autonomous shared update" }));
      const rejected = await acceptDraftDocumentUpdate({
        context: gustav,
        mailboxId,
        draftId: draft.id,
        generation: current.generation,
        baseCursor: current.fresh.cursor,
        update,
      });
      refused(rejected);
    });

  for (const editor of ["person", "delegated"] as const)
    test(`shared table actions adopt human input and refuse autonomous table changes (${editor})`, async () => {
      const human = editor === "person" ? owner : delegated;
      const draft = await suggest("| Item | Cost |\n| --- | --- |\n| Paper | 4 |\n");
      await sql`UPDATE mail.drafts SET edit_mode = 'shared', body_format = 'markdown' WHERE id = ${draft.id}::uuid`;
      const initial = unwrap(await readDraftDocument({ context: human, mailboxId, draftId: draft.id }));
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, initial.fresh.state);
        const text = doc.getText(SHARED_TEXT_NAME);
        const table = findTables(text.toString())[0]!;
        const intent = captureTableAction(text, "rowBelow", {
          tableFrom: table.from,
          rowFrom: gridLine(table, 1)!.from,
          columnFrom: table.lines[0]!.cells[0]!.from,
          row: 1,
          column: 0,
        });
        const target = { mailboxId, draftId: draft.id, generation: initial.generation, actionId: crypto.randomUUID(), intent };
        const result = unwrap(await applyDraftTableAction({ ...target, context: human }));
        expect(result.persisted).toBeTrue();
        expect(unwrap(await drafts.getDraft(owner, mailboxId, draft.id)).suggestion).toBeFalse();
        refused(await applyDraftTableAction({ ...target, actionId: crypto.randomUUID(), context: gustav }));
      } finally {
        doc.destroy();
      }
    });

  for (const editor of ["person", "delegated"] as const)
    test(`published human input survives SQL rollback and service projection recovers adoption (${editor})`, async () => {
      const human = editor === "person" ? owner : delegated;
      const draft = await suggest();
      await sql`UPDATE mail.drafts SET edit_mode = 'shared' WHERE id = ${draft.id}::uuid`;
      const initial = unwrap(await readDraftDocument({ context: human, mailboxId, draftId: draft.id }));
      const update = await createDraftRevisionUpdate(
        initial.fresh.state,
        { ...initial.fresh.content, body: "Retained human text" },
        { deadline: Date.now() + 10_000 },
      );
      await expect(
        sql.begin(async (db) => {
          const locked = unwrap(await lockDraftDocumentInTransaction({ context: human, db, mailboxId, draftId: draft.id }));
          unwrap(await locked.accept({ generation: initial.generation, baseCursor: initial.fresh.cursor, update }));
          throw new Error("Simulated commit failure");
        }),
      ).rejects.toThrow("Simulated commit failure");
      expect(await adoption(draft.id)).toBeNull();
      // An autonomous mutation must discover retained human edits before either merge or replacement.
      refused(await save(draft, gustav, { body: "Must never replace retained input" }));
      expect(await adoption(draft.id)).not.toBeNull();
      unwrap(
        await sql.begin(async (db) => {
          const locked = unwrap(await lockDraftDocumentInTransaction({ context: gustav, db, mailboxId, draftId: draft.id }));
          return locked.project();
        }),
      );
      const projected = unwrap(await drafts.getDraft(owner, mailboxId, draft.id));
      expect(projected.body).toBe("Retained human text");
      expect(projected.suggestion).toBeFalse();
      expect(projected.lastEditedBy.kind).toBe("service_account");
    });
});
