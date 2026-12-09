import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  MessageDraftCreateDataSchema,
  type MessageDraftCreateInput,
  MessageDraftCreateInputSchema,
  MessageDraftSendersDataSchema,
  MessageDraftSendersInputSchema,
} from "@k2b/cloud/contracts";
import type { AccessSubject } from "@k2b/cloud/server";
import { crypto as stdCrypto } from "@k2b/stdlib";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { createEventInvitationDraft, getEventInvitationContext } from "./calendar-invitations";
import type { MessageDraftRequest } from "./message-draft-integration";

// #4777: Spaces drafts an event's invitation through whichever app offers the messageDrafts role; here "post" and "fax",
// neither of them Mail. Core and the two apps answer through the request's transport.
const suite = databaseSuite();

const unused = async () => ({ ok: false as const, error: { code: "NOT_FOUND", message: "Unused", status: 404 as const } });
const provider = (appId: string, name: string) => ({
  appId,
  appName: name,
  appIcon: "mail",
  appDescription: `${name} drafts messages.`,
  manifest: compileCapabilityManifest(appId, {
    protocolVersion: 2,
    types: {
      account: { title: `${name} account`, description: "An account that sends messages." },
      sender: { title: "Sender", description: "A verified sender of an account." },
      draft: { title: "Draft", description: "An editable message." },
    },
    queries: {
      "draft.senders": {
        title: "List senders",
        description: "List senders.",
        input: MessageDraftSendersInputSchema,
        data: MessageDraftSendersDataSchema,
        openWorld: false,
        run: unused,
      },
    },
    actions: {
      "draft.create": {
        title: "Create draft",
        description: "Create a draft.",
        input: MessageDraftCreateInputSchema,
        data: MessageDraftCreateDataSchema,
        destructive: false,
        openWorld: false,
        idempotency: "required",
        run: unused,
      },
    },
    messageDrafts: { senders: "draft.senders", create: "draft.create" },
  }),
});

const sender = (appId: string, account: string, identity: string, isDefault = true) => ({
  account: { type: `${appId}.account`, id: account },
  accountTitle: `Team ${account}`,
  identity: { type: `${appId}.sender`, id: identity },
  label: "Team",
  name: "Team",
  address: `team-${account}@example.test`,
  isDefault,
});

type Call = { app: string; capability: string; input: unknown; idempotencyKey: string | null; locale: string | null };

/** Core and the providers: the catalog lists both apps; each app lists one account and creates numbered drafts. */
const cloud = (options: { refuse?: string } = {}) => {
  const calls: Call[] = [];
  let catalogReads = 0;
  const transport = async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/capabilities/v1/catalog") {
      catalogReads++;
      return Response.json({ protocolVersion: 2, apps: [provider("post", "Post"), provider("fax", "Fax")], page: { hasMore: false } });
    }
    const [, , , , , app = "", capability = ""] = path.split("/");
    const body = (await request.json()) as { input: unknown };
    calls.push({
      app,
      capability,
      input: body.input,
      idempotencyKey: request.headers.get("idempotency-key"),
      locale: request.headers.get("x-cloud-locale"),
    });
    if (capability === "draft.senders") return Response.json({ data: [sender(app, "Acc-1", "Snd-1")], page: { hasMore: false } });
    if (capability === "draft.create") {
      if (options.refuse) return Response.json({ code: "SENDER_IDENTITY_UNVERIFIED", message: options.refuse }, { status: 409 });
      return Response.json({ data: { draft: { type: `${app}.draft`, id: `Draft-${calls.length}` } } });
    }
    return Response.json({ code: "NOT_FOUND", message: "Unknown capability" }, { status: 404 });
  };
  const request: MessageDraftRequest = { authorization: "Bearer person", locale: "de", transport };
  return { calls, request, catalogReads: () => catalogReads };
};

const withEvent = async (run: (event: { spaceId: string; itemId: string; subject: AccessSubject }) => Promise<void>) => {
  const suffix = crypto.randomUUID();
  let userId: string | null = null;
  let spaceId: string | null = null;
  let accessId: string | null = null;
  try {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`invitation-drafts-${suffix}`}, 'local', 'user', 'Invitation Drafts', ${`invitation-drafts-${suffix}@example.test`})
      RETURNING id
    `;
    userId = user!.id;
    const [space] = await sql<{ id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name, color)
      VALUES (${stdCrypto.common.readableId(6)}, ${`Invitation Drafts ${suffix}`}, '#3b82f6')
      RETURNING id
    `;
    spaceId = space!.id;
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'write') RETURNING id
    `;
    accessId = access!.id;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${accessId}::uuid)`;
    const [column] = await sql<{ id: string }[]>`
      INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done)
      VALUES (${stdCrypto.common.readableId(6)}, ${spaceId}::uuid, 'Calendar', 1024, false)
      RETURNING id
    `;
    const [item] = await sql<{ id: string }[]>`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at, rank, created_by)
      VALUES (
        ${stdCrypto.common.readableId(6)}, ${spaceId}::uuid, ${column!.id}::uuid, 'Planning',
        '2026-08-12T10:00:00.000Z'::timestamptz, '2026-08-12T11:00:00.000Z'::timestamptz, 1024, ${userId}::uuid
      )
      RETURNING id
    `;
    await run({ spaceId, itemId: item!.id, subject: { type: "user", userId } });
  } finally {
    if (spaceId) await sql`DELETE FROM spaces.spaces WHERE id = ${spaceId}::uuid`;
    if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }
};

const draftInput = (provider: string, overrides: { account?: string; identity?: string } = {}) => ({
  idempotencyKey: crypto.randomUUID(),
  provider,
  account: { type: `${provider}.account`, id: overrides.account ?? "Acc-1" },
  identity: { type: `${provider}.sender`, id: overrides.identity ?? "Snd-1" },
  attendees: [{ name: "Kim", address: "kim@example.test" }],
  method: "request" as const,
});

suite("event invitations drafted through any message-draft app (integration)", () => {
  test("the context lists every app's accounts under the app's own words", async () => {
    await withEvent(async (event) => {
      const { request, calls, catalogReads } = cloud();
      const context = await getEventInvitationContext({ ...event, request });
      if (!context.ok) throw new Error(context.error.message);
      expect(context.data.accounts.map((account) => [account.provider, account.providerName, account.accountLabel, account.name])).toEqual([
        ["post", "Post", "Post account", "Team Acc-1"],
        ["fax", "Fax", "Fax account", "Team Acc-1"],
      ]);
      expect(context.data.lastDelivery).toBeNull();
      // One discovery per read, and the person's locale goes with every call.
      expect(catalogReads()).toBe(1);
      expect(calls.map((call) => [call.app, call.capability, call.locale])).toEqual([
        ["post", "draft.senders", "de"],
        ["fax", "draft.senders", "de"],
      ]);
    });
  });

  test("a draft goes to the chosen app with the calendar file, links to it, and a retry with the key returns it", async () => {
    await withEvent(async (event) => {
      const { request, calls } = cloud();
      const input = draftInput("fax");
      const drafted = await createEventInvitationDraft({ ...event, input, request });
      if (!drafted.ok) throw new Error(drafted.error.message);
      const create = calls.find((call) => call.capability === "draft.create");
      expect(create).toMatchObject({ app: "fax", idempotencyKey: input.idempotencyKey });
      const sent = MessageDraftCreateInputSchema.parse(create?.input) satisfies MessageDraftCreateInput;
      expect(sent).toMatchObject({ account: input.account, identity: input.identity, to: [{ name: "Kim", address: "kim@example.test" }] });
      expect(sent.attachments[0]).toMatchObject({
        filename: "invitation.ics",
        contentType: "text/calendar; method=REQUEST; charset=utf-8",
      });
      expect(Buffer.from(sent.attachments[0]!.base64, "base64").toString("utf8")).toContain("METHOD:REQUEST");
      expect(drafted.data).toEqual({
        draft: { type: "fax.draft", id: "Draft-2" },
        href: "/open/fax.draft/~Draft-2",
        sequence: 0,
        method: "request",
      });
      const [stored] = await sql<{ provider_app_id: string; mailbox_id: string; draft_type: string; draft_id: string }[]>`
        SELECT provider_app_id, mailbox_id, draft_type, draft_id FROM spaces.calendar_invitation_deliveries
        WHERE idempotency_key = ${input.idempotencyKey}::uuid`;
      expect(stored).toEqual({ provider_app_id: "fax", mailbox_id: "Acc-1", draft_type: "fax.draft", draft_id: "Draft-2" });

      const creates = calls.filter((call) => call.capability === "draft.create").length;
      expect(await createEventInvitationDraft({ ...event, input, request })).toEqual(drafted);
      expect(calls.filter((call) => call.capability === "draft.create")).toHaveLength(creates);

      const context = await getEventInvitationContext({ ...event, request });
      if (!context.ok) throw new Error(context.error.message);
      expect(context.data.lastDelivery).toMatchObject({
        state: "drafted",
        providerName: "Fax",
        draft: { type: "fax.draft", id: "Draft-2" },
      });
    });
  });

  test("the same key with another app or account is a conflict, and an unknown app or sender is refused", async () => {
    await withEvent(async (event) => {
      const { request } = cloud();
      const input = draftInput("post");
      expect(await createEventInvitationDraft({ ...event, input, request })).toMatchObject({ ok: true });
      // The same account and sender IDs at another app are another request.
      expect(
        await createEventInvitationDraft({ ...event, input: { ...draftInput("fax"), idempotencyKey: input.idempotencyKey }, request }),
      ).toMatchObject({
        ok: false,
        error: { code: "IDEMPOTENCY_CONFLICT" },
      });
      expect(
        await createEventInvitationDraft({ ...event, input: { ...draftInput("mail"), idempotencyKey: crypto.randomUUID() }, request }),
      ).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
      expect(await createEventInvitationDraft({ ...event, input: draftInput("post", { account: "Acc-2" }), request })).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
      expect(await createEventInvitationDraft({ ...event, input: draftInput("post", { identity: "Snd-2" }), request })).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    });
  });

  test("an app's refusal stays on the delivery and in the context, named by that app", async () => {
    await withEvent(async (event) => {
      const { request } = cloud({ refuse: "The sender is not verified" });
      const input = draftInput("post");
      expect(await createEventInvitationDraft({ ...event, input, request })).toMatchObject({ ok: false });
      const context = await getEventInvitationContext({ ...event, request });
      if (!context.ok) throw new Error(context.error.message);
      expect(context.data.lastDelivery).toMatchObject({
        state: "failed",
        providerName: "Post",
        draft: null,
        errorMessage: "The sender is not verified",
      });
    });
  });
});
