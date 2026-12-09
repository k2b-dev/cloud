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
      team: { title: `${name} team`, description: "A shared account whose IDs may repeat an account's." },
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

type SendersAnswer = (app: string, input: { cursor?: string }, signal: AbortSignal) => Response | Promise<Response> | undefined;

/** Never answers; ends only when the caller gives up. */
const hang = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));

/**
 * Core and the providers: the catalog lists the apps (post and fax unless named); each app lists one account and
 * creates numbered drafts. `senders` answers an app's sender list instead, when it returns a response.
 */
const cloud = (options: { refuse?: string; apps?: [string, string][]; senders?: SendersAnswer } = {}) => {
  const calls: Call[] = [];
  let catalogReads = 0;
  const apps = options.apps ?? [
    ["post", "Post"],
    ["fax", "Fax"],
  ];
  const transport = async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/capabilities/v1/catalog") {
      catalogReads++;
      return Response.json({ protocolVersion: 2, apps: apps.map(([id, name]) => provider(id, name)), page: { hasMore: false } });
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
    if (capability === "draft.senders") {
      const answer = await options.senders?.(app, body.input as { cursor?: string }, request.signal);
      return answer ?? Response.json({ data: [sender(app, "Acc-1", "Snd-1")], page: { hasMore: false } });
    }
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
      // One discovery per read, and the person's locale goes with every call; the apps answer side by side.
      expect(catalogReads()).toBe(1);
      expect(calls.map((call) => [call.app, call.capability, call.locale]).sort()).toEqual([
        ["fax", "draft.senders", "de"],
        ["post", "draft.senders", "de"],
      ]);
    });
  });

  test("a cursor whose sender is gone starts the list once more without a cursor", async () => {
    await withEvent(async (event) => {
      let conflicts = 0;
      const { request, calls } = cloud({
        apps: [["post", "Post"]],
        senders: (app, input) => {
          if (!input.cursor)
            return Response.json({ data: [sender(app, "Acc-1", "Snd-1")], page: { hasMore: true, nextCursor: "after-1" } });
          if (conflicts++ === 0) return Response.json({ code: "CONFLICT", message: "The cursor's sender is gone" }, { status: 409 });
          return Response.json({ data: [sender(app, "Acc-2", "Snd-2")], page: { hasMore: false } });
        },
      });
      const context = await getEventInvitationContext({ ...event, request });
      if (!context.ok) throw new Error(context.error.message);
      // The first page counts once: the restart replaces what the stale listing had read.
      expect(context.data.accounts.map((account) => account.account.id)).toEqual(["Acc-1", "Acc-2"]);
      expect(calls.map((call) => (call.input as { cursor?: string }).cursor ?? null)).toEqual([null, "after-1", null, "after-1"]);
    });
  });

  test("a provider that fails or does not answer drops out and the others stay usable; only all failing fails", async () => {
    await withEvent(async (event) => {
      const broken: SendersAnswer = (app, input, signal) => {
        if (app === "post") return Response.json({ code: "INTERNAL", message: "Post is down" }, { status: 500 });
        if (app === "fax") return hang(signal);
        // Relay's list conflicts on every cursor: after one restart it drops out like the others.
        if (app === "relay" && input.cursor) return Response.json({ code: "CONFLICT", message: "Gone" }, { status: 409 });
        if (app === "relay")
          return Response.json({ data: [sender(app, "Acc-1", "Snd-1")], page: { hasMore: true, nextCursor: "after-1" } });
        return undefined;
      };
      const started = performance.now();
      const { request } = cloud({
        apps: [
          ["post", "Post"],
          ["fax", "Fax"],
          ["relay", "Relay"],
          ["mail", "Mail"],
        ],
        senders: broken,
      });
      const context = await getEventInvitationContext({ ...event, request });
      if (!context.ok) throw new Error(context.error.message);
      expect(context.data.accounts.map((account) => [account.provider, account.account.id])).toEqual([["mail", "Acc-1"]]);
      // The hanging app ends at its own deadline, a fifth of the HTTP idle budget, not at the request's end.
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(await createEventInvitationDraft({ ...event, input: draftInput("mail"), request })).toMatchObject({ ok: true });

      const none = cloud({
        apps: [
          ["post", "Post"],
          ["fax", "Fax"],
        ],
        senders: broken,
      });
      expect(await getEventInvitationContext({ ...event, request: none.request })).toMatchObject({ ok: false });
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

  test("the same key with an account or sender of another type but the same ID is a conflict", async () => {
    await withEvent(async (event) => {
      const team = (app: string) => ({ type: `${app}.team`, id: "Acc-1" });
      const { request } = cloud({
        senders: (app) =>
          Response.json({
            data: [
              sender(app, "Acc-1", "Snd-1"),
              { ...sender(app, "Acc-1", "Snd-1", false), identity: { type: `${app}.team`, id: "Snd-1" } },
              { ...sender(app, "Acc-1", "Snd-1"), account: team(app) },
            ],
            page: { hasMore: false },
          }),
      });
      const input = draftInput("post");
      expect(await createEventInvitationDraft({ ...event, input, request })).toMatchObject({ ok: true });
      for (const other of [
        { ...input, account: team("post") },
        { ...input, identity: { type: "post.team", id: "Snd-1" } },
      ])
        expect(await createEventInvitationDraft({ ...event, input: other, request })).toMatchObject({
          ok: false,
          error: { code: "IDEMPOTENCY_CONFLICT" },
        });
    });
  });

  test("a Mail draft that a release before the provider columns wrote reads as a Mail draft and is not drafted again", async () => {
    await withEvent(async (event) => {
      const { request, calls } = cloud({
        apps: [["mail", "Mail"]],
        senders: () =>
          Response.json({
            data: [
              {
                ...sender("mail", "Box-1", "Snd-1"),
                account: { type: "mail.mailbox", id: "Box-1" },
                identity: { type: "mail.sender-identity", id: "Snd-1" },
              },
            ],
            page: { hasMore: false },
          }),
      });
      const key = crypto.randomUUID();
      // What such a release inserts after this release's start: no provider, account, sender or draft type.
      await sql`
        INSERT INTO spaces.calendar_invitation_deliveries (
          idempotency_key, item_id, mailbox_id, sender_identity_id, sequence, method, state, draft_id
        ) VALUES (${key}::uuid, ${event.itemId}::uuid, 'Box-1', 'Snd-1', 0, 'request', 'drafted', 'Old-1')
      `;
      const context = await getEventInvitationContext({ ...event, request });
      if (!context.ok) throw new Error(context.error.message);
      expect(context.data.lastDelivery).toMatchObject({ state: "drafted", draft: { type: "mail.draft", id: "Old-1" } });
      const replay = await createEventInvitationDraft({
        ...event,
        input: {
          idempotencyKey: key,
          provider: "mail",
          account: { type: "mail.mailbox", id: "Box-1" },
          identity: { type: "mail.sender-identity", id: "Snd-1" },
          attendees: [{ name: "Kim", address: "kim@example.test" }],
          method: "request",
        },
        request,
      });
      expect(replay).toMatchObject({ ok: true, data: { draft: { type: "mail.draft", id: "Old-1" }, href: "/open/mail.draft/~Old-1" } });
      expect(calls.filter((call) => call.capability === "draft.create")).toEqual([]);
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
