import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { fromBase64, toBase64 } from "@k2b/cloud/shared-text";
import { unwrap } from "@k2b/stdlib";
import * as Y from "yjs";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import "../../../../../../scripts/fixtures/authorization-preload";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { prepareDraftSendBinding } from "../../test/fixtures/draft-send";
import { reviewedDraftContentHash } from "../../test/fixtures/send-content";
import { mailCapabilities } from "../capabilities";
import { mailCommandSchema } from "../contracts";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "../service/access";
import { accountSorts, type Person } from "../service/account-sorts.test-fixture";
import { commandRefusal, type StoredCommandAuthorization } from "../service/command-authorization";
import { executeMutationCommand, executeOutboxSubmission } from "../service/command-runtime";
import { createMailbox } from "../service/mailboxes";
import app from ".";

// Anna works in the browser and with two programs that have all her rights. Everything here goes through the public
// routes, with a real session or a real API key.

type SignIn = Record<string, string>;
const Draft = z.looseObject({ id: z.string(), revision: z.number(), body: z.string(), attachments: z.array(z.looseObject({})) });
const Session = z.looseObject({
  generation: z.string(),
  revision: z.number(),
  fresh: z.looseObject({ state: z.string(), cursor: z.string().nullable() }),
});
const Lease = z.looseObject({ token: z.string(), holder: z.looseObject({ id: z.string() }) });
const Moves = z.looseObject({ commands: z.array(z.looseObject({ id: z.string() })) });
const Prepared = z.object({
  data: z.looseObject({ uploadId: z.uuid() }),
  stream: z.looseObject({ id: z.string() }),
});
/** Each entry has no right of its own to the mailbox, or too little of it. */
const OUTSIDE = ["other object", "organization", "app"] as const;

suiteFor(
  "database",
  "nats",
  "valkey",
)("One person in the browser and with programs", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  useRegisteredTestApp("mail");
  const { addPerson, addCaller, cleanUp } = accountSorts("mail-programs");
  let anna: Person;
  let ben: Person;
  let mailboxId = "";
  let box = "";
  let senderId = "";
  let sender = "";
  let inboxId = "";
  let inbox = "";
  let archive = "";
  let annas: Record<"browser" | "first program" | "second program", SignIn>;
  let firstProgram: { id: string; credentialId: string };
  let secondProgram: { id: string; credentialId: string };
  let bens: SignIn;
  let own: { id: string; signIn: SignIn };
  let object: { id: string; signIn: SignIn };
  let outside: Record<(typeof OUTSIDE)[number] | "own without an entry", SignIn>;

  const browserOf = async (person: Person): Promise<SignIn> => ({ cookie: `session_token=${await createTestSession(person.id)}` });
  const keyOf = async (serviceAccountId: string, scopes: string[] | null = null) => {
    const key = unwrap(await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Script", scopes }));
    return { id: serviceAccountId, credentialId: key.credential.id, signIn: { authorization: `Bearer ${key.token}` } as SignIn };
  };
  const programOf = async (person: Person, name: string, scopes: string[] | null = null) =>
    keyOf(unwrap(await serviceAccounts.createUserDelegated({ name, delegatedUserId: person.id })).id, scopes);
  const deleteAccount = (id: string) => sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  const grant = async (principal: Parameters<typeof grantMailboxAccess>[0]["principal"], permission: "read" | "write") =>
    unwrap(await grantMailboxAccess({ context: anna.context, mailboxId, principal, permission }));

  const call = async (by: SignIn, method: string, path: string, body?: unknown) => {
    const response = await app.request(`/mailboxes/${box}${path}`, {
      method,
      headers: {
        ...by,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined || body instanceof Uint8Array ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
  };
  const content = (body: string, subject = "Offer") => ({
    senderIdentityId: sender,
    to: [{ address: "customer@example.test" }],
    cc: [],
    bcc: [],
    subject,
    body,
    format: "plain" as const,
    priority: "normal" as const,
    requestDeliveryReceipt: false,
    requestReadReceipt: false,
  });
  const newDraft = async (by: SignIn, body = "Begun", subject?: string) => {
    const { status, body: draft } = await call(by, "POST", "/drafts", content(body, subject));
    expect({ status, draft }).toMatchObject({ status: 200 });
    return Draft.parse(draft);
  };
  const change = (by: SignIn, draft: { id: string; revision: number }, body: string) =>
    call(by, "PUT", `/drafts/${draft.id}`, { expectedRevision: draft.revision, draft: content(body) });
  const internalId = async (draft: { id: string }) =>
    (await sql<{ id: string }[]>`SELECT id FROM mail.drafts WHERE short_id = ${draft.id} AND mailbox_id = ${mailboxId}::uuid`)[0]!.id;
  const sendInput = async (draft: { id: string; revision: number }, idempotencyKey: string, scheduled = true) => ({
    kind: "send",
    draftId: draft.id,
    expectedDraftRevision: draft.revision,
    expectedContentHash: await reviewedDraftContentHash(anna.context, mailboxId, await internalId(draft), draft.revision),
    senderIdentityId: sender,
    ...(scheduled ? { scheduledAt: new Date(Date.now() + 3600_000).toISOString() } : {}),
    undoSeconds: 0,
    idempotencyKey,
  });
  const send = async (by: SignIn, draft: { id: string; revision: number }, key: string = crypto.randomUUID()) => {
    const sent = await call(by, "POST", "/commands", await sendInput(draft, key));
    expect(sent).toMatchObject({ status: 200 });
    return mailCommandSchema.parse(sent.body);
  };
  const commandRow = async (id: string) =>
    (
      await sql<
        { state: string; last_error_code: string | null; last_error_message: string | null; provider_effect_started_at: Date | null }[]
      >`
        SELECT state, last_error_code, last_error_message, provider_effect_started_at FROM mail.commands WHERE id = ${id}::uuid`
    )[0]!;

  /** A message in the inbox with a conversation of its own. */
  const newConversation = async () => {
    const [conversation] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Question', 'Customer', now()) RETURNING id, short_id`;
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${crypto.randomUUID()}@example.test>`}, 'Question', now(), 1,
        ${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0")}, 'complete') RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0)`;
    const [ref] = await sql<{ id: string }[]>`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      SELECT ${inboxId}::uuid, ${message!.id}::uuid, 1, COALESCE(max(uid), 0) + 1 FROM mail.remote_message_refs
      WHERE folder_id = ${inboxId}::uuid RETURNING id`;
    await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags)
      VALUES (${ref!.id}::uuid, ${inboxId}::uuid, ${message!.id}::uuid, ARRAY[]::text[])`;
    return conversation!.short_id;
  };
  const move = async (by: SignIn) => {
    const conversation = await newConversation();
    const moved = await call(by, "POST", `/conversations/${conversation}/actions`, {
      kind: "move_to_folder",
      sourceFolderId: inbox,
      destinationFolderId: archive,
      idempotencyKey: crypto.randomUUID(),
    });
    expect(moved).toMatchObject({ status: 200 });
    return { conversation, commandId: Moves.parse(moved.body).commands[0]!.id };
  };
  const undo = (by: SignIn, { conversation, commandId }: Awaited<ReturnType<typeof move>>) =>
    call(by, "POST", `/conversations/${conversation}/actions/undo`, { commandIds: [commandId] });

  beforeAll(async () => {
    anna = await addPerson();
    ben = await addPerson();
    await sql`UPDATE auth.users SET display_name = 'Ben Example' WHERE id = ${ben.id}::uuid`;
    const mailbox = unwrap(await createMailbox(anna.context, { name: "Team" }));
    mailboxId = mailbox.id;
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    box = row!.short_id;
    const [identity] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, is_default, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Team', 'Team', 'writer@example.test', true, 'verified') RETURNING id, short_id`;
    senderId = identity!.id;
    sender = identity!.short_id;
    await prepareDraftSendBinding(mailboxId, senderId);
    const folders = await sql<{ id: string; short_id: string; role: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      SELECT folder.short_id, resource.id, folder.role, folder.role, folder.role, 'current'
      FROM mail.remote_resources resource, (VALUES (${newShortId()}, 'inbox'), (${newShortId()}, 'archive')) folder(short_id, role)
      WHERE resource.mailbox_id = ${mailboxId}::uuid RETURNING id, short_id, role`;
    for (const folder of folders)
      await sql`INSERT INTO mail.binding_folder_refs
          (binding_id, folder_id, remote_path, uid_validity, uid_next, effective_rights, last_verified_at)
        SELECT binding.id, ${folder.id}::uuid, ${folder.role}, 1, 2,
          ARRAY['read', 'write_flags', 'insert', 'move', 'delete_messages']::text[], now()
        FROM mail.provider_bindings binding JOIN mail.remote_resources resource ON resource.id = binding.remote_resource_id
        WHERE resource.mailbox_id = ${mailboxId}::uuid`;
    const folder = (role: string) => folders.find((one) => one.role === role)!;
    inboxId = folder("inbox").id;
    inbox = folder("inbox").short_id;
    archive = folder("archive").short_id;

    const [first, second] = [await programOf(anna, "First program"), await programOf(anna, "Second program")];
    firstProgram = first;
    secondProgram = second;
    annas = { browser: await browserOf(anna), "first program": first.signIn, "second program": second.signIn };
    bens = await browserOf(ben);
    await grant({ type: "user", userId: ben.id }, "write");
    own = await keyOf(unwrap(await serviceAccounts.createOwnOfPerson({ name: "Newsletter", userId: anna.id })).id);
    await grant({ type: "service_account", serviceAccountId: own.id }, "write");
    const added = async (sort: "object" | (typeof OUTSIDE)[number]) =>
      keyOf((await addCaller(sort, { shortId: box }, { person: anna })).account!.id, sort === "app" ? ["admin"] : null);
    object = await added("object");
    await grant({ type: "service_account", serviceAccountId: object.id }, "write");
    const [other, organization, appItself] = [await added("other object"), await added("organization"), await added("app")];
    const alone = await keyOf(unwrap(await serviceAccounts.createOwnOfPerson({ name: "Alone", userId: anna.id })).id);
    outside = {
      "other object": other.signIn,
      organization: organization.signIn,
      app: appItself.signIn,
      "own without an entry": alone.signIn,
    };
    // Written past the check of Cloud, which refuses such an entry: it must give the account of an app nothing.
    const [entry] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
      VALUES (${appItself.id}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${entry!.id}::uuid)`;
  });

  afterAll(async () => {
    if (mailboxId) {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
    const people = [anna, ben].flatMap((person) => (person ? [person.id] : []));
    for (const id of people) await sql`DELETE FROM auth.service_accounts WHERE owned_by_user_id = ${id}::uuid`;
    await cleanUp();
  });

  const lockMode = async (edit: "lock" | "shared", run: () => Promise<void>) => {
    await sql`UPDATE mail.mailboxes SET draft_edit_mode = ${edit} WHERE id = ${mailboxId}::uuid`;
    try {
      await run();
    } finally {
      await sql`UPDATE mail.mailboxes SET draft_edit_mode = 'shared' WHERE id = ${mailboxId}::uuid`;
    }
  };

  for (const mode of ["shared", "lock"] as const)
    test(`a draft goes on in the browser and in both programs, whoever began it: ${mode}`, () =>
      lockMode(mode, async () => {
        for (const [begins, signIn] of Object.entries(annas)) {
          let draft = await newDraft(signIn);
          for (const [goesOn, other] of Object.entries(annas)) {
            const changed = await change(other, draft, `${draft.body} ${goesOn}`);
            expect({ begins, goesOn, changed }).toMatchObject({ changed: { status: 200 } });
            // The revision from before is refused, also for the same person.
            if (mode === "lock") expect((await change(signIn, draft, "An old text")).status).toBe(409);
            draft = Draft.parse(changed.body);
          }
          expect(draft.body).toBe("Begun browser first program second program");
        }
      }));

  const read = async (by: SignIn, draft: { id: string }) => Draft.parse((await call(by, "GET", `/drafts/${draft.id}`)).body);
  const adopted = { status: 409, body: { code: "DRAFT_ADOPTED" } };

  test("a draft belongs to everybody who may edit the mailbox, and to nobody else", async () => {
    const readsOnly = (await programOf(anna, "Reads", ["read"])).signIn;
    const draft = await newDraft(annas.browser);
    const colleagues = { own: own.signIn, object: object.signIn, ben: bens, "the second program": annas["second program"] };
    for (const [who, by] of Object.entries(colleagues))
      expect({ who, changed: await change(by, await read(by, draft), `Changed by ${who}`) }).toMatchObject({ changed: { status: 200 } });
    const now = await read(annas.browser, draft);
    expect(now.body).toBe("Changed by the second program");
    for (const [who, by] of Object.entries(outside)) {
      expect({ who, status: (await call(by, "GET", `/drafts/${draft.id}`)).status }).toEqual({ who, status: 404 });
      expect({ who, status: (await change(by, now, "No")).status }).toEqual({ who, status: 404 });
    }
    expect(await read(readsOnly, draft)).toMatchObject({ body: now.body });
    expect((await change(readsOnly, now, "No")).status).toBe(403);
    expect(await read(annas.browser, draft)).toEqual(now);
  });

  test("an account with rights of its own does not replace what a program of Anna began and a person goes on with", async () => {
    const draft = await newDraft(annas["first program"]);
    for (const [who, by] of Object.entries({ "the browser": annas.browser, ben: bens, "the second program": annas["second program"] })) {
      expect({ who, changed: await change(by, await read(by, draft), `Changed by ${who}`) }).toMatchObject({ changed: { status: 200 } });
      const now = await read(annas.browser, draft);
      for (const other of [own.signIn, object.signIn]) expect(await change(other, now, "No")).toMatchObject(adopted);
      expect(await read(annas.browser, draft)).toEqual(now);
    }
  });

  test("an account with rights of its own writes under its own name", async () => {
    const { id } = await newDraft(own.signIn);
    expect(await read(annas.browser, { id })).toMatchObject({ suggestedBy: "Newsletter", lastEditedByDisplayName: "Newsletter" });
    const begun = await newDraft(annas.browser);
    expect((await change(own.signIn, begun, "Changed")).status).toBe(200);
    expect(await read(annas.browser, begun)).toMatchObject({
      createdBy: { kind: "user", userId: anna.id },
      lastEditedBy: { kind: "service_account", serviceAccountId: own.id, delegatedUserId: null },
      lastEditedByDisplayName: "Newsletter",
    });
  });

  test("the first program edits, and the browser and the second program go on without a dispute; others have to take over", () =>
    lockMode("lock", async () => {
      const draft = await newDraft(annas.browser);
      const lease = (by: SignIn, takeover = false) => call(by, "POST", `/drafts/${draft.id}/lease`, { takeover });
      const held = { status: 409, body: { code: "DRAFT_LEASE_HELD" } };
      const first = Lease.parse((await lease(annas["first program"])).body);
      expect(first.holder).toMatchObject({ kind: "service_account", id: firstProgram.id, displayName: "First program" });
      for (const by of [bens, own.signIn, object.signIn]) {
        expect(await lease(by)).toMatchObject(held);
        expect(await change(by, draft, "No")).toMatchObject(held);
        expect(await call(by, "GET", `/drafts/${draft.id}/lease`)).toMatchObject({ body: { own: false } });
      }
      for (const by of [annas.browser, annas["second program"]]) {
        expect(await call(by, "GET", `/drafts/${draft.id}/lease`)).toMatchObject({ body: { own: true } });
        // The same lease goes on.
        expect(await lease(by)).toMatchObject({ status: 200, body: { token: first.token } });
        expect((await call(by, "PUT", `/drafts/${draft.id}/lease`, { token: first.token })).status).toBe(200);
      }
      // The browser becomes the one who edits, and the program has to ask again.
      const browser = Lease.parse((await lease(annas.browser, true)).body);
      expect(browser.holder).toMatchObject({ kind: "user", id: anna.id, displayName: "Anna Example" });
      expect((await call(annas["first program"], "PUT", `/drafts/${draft.id}/lease`, { token: first.token })).status).toBe(409);
      expect(await lease(annas["first program"])).toMatchObject({ status: 200, body: { token: browser.token } });
      expect((await change(annas.browser, draft, "Finished")).status).toBe(200);
      // An account with rights of its own takes over like another person, and is another person for Anna.
      expect(await lease(own.signIn, true)).toMatchObject({ status: 200, body: { holder: { id: own.id, displayName: "Newsletter" } } });
      for (const by of Object.values(annas)) expect(await lease(by)).toMatchObject(held);
      for (const by of Object.values(outside)) expect((await lease(by, true)).status).toBe(404);
    }));

  test("the browser and a program write into the same open draft", async () => {
    const draft = await newDraft(annas.browser, "Begun.");
    const document = `/drafts/${draft.id}/document`;
    const asAnna = `?expectedUserId=${anna.id}`;
    /** One change as the editor makes it, on top of the text that this sign-in reads now. */
    const write = async (by: SignIn, query: string, text: string) => {
      const opened = Session.parse((await call(by, "GET", `${document}${query}`)).body);
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, fromBase64(opened.fresh.state));
        const before = Y.encodeStateVector(doc);
        const body = doc.getText("codemirror");
        body.insert(body.length, text);
        return await call(by, "POST", `${document}/updates${query}`, {
          generation: opened.generation,
          baseCursor: opened.fresh.cursor,
          payload: toBase64(Y.encodeStateAsUpdate(doc, before)),
        });
      } finally {
        doc.destroy();
      }
    };
    // The browser says for whom it writes. A program may say it too, and an account with rights of its own is not Anna.
    for (const [by, query] of [
      [own.signIn, ""],
      [annas.browser, asAnna],
      [annas["first program"], ""],
      [annas["second program"], asAnna],
    ] as const)
      expect(await write(by, query, " More.")).toMatchObject({ status: 200, body: { status: "accepted" } });
    for (const [by, query] of [
      [annas.browser, ""],
      [annas.browser, `?expectedUserId=${ben.id}`],
      [bens, asAnna],
      [own.signIn, asAnna],
      [object.signIn, asAnna],
    ] as const)
      expect(await call(by, "GET", `${document}${query}`)).toMatchObject({ status: 403, body: { code: "DRAFT_ACCOUNT_MISMATCH" } });
    for (const by of Object.values(outside)) expect((await call(by, "GET", document)).status).toBe(404);
    expect(Draft.parse((await call(annas.browser, "GET", `/drafts/${draft.id}`)).body).body).toBe("Begun. More. More. More. More.");
  });

  test("a mail sent twice with the same request goes out once, also from two sign-ins at the same moment", async () => {
    for (const [one, two] of [
      ["browser", "browser"],
      ["browser", "first program"],
      ["first program", "browser"],
      ["first program", "second program"],
    ] as const)
      for (const together of [true, false]) {
        const draft = await newDraft(annas.browser);
        const input = await sendInput(draft, crypto.randomUUID(), false);
        const ask = (by: SignIn) => call(by, "POST", "/commands", input);
        const answers = together ? await Promise.all([ask(annas[one]), ask(annas[two])]) : [await ask(annas[one]), await ask(annas[two])];
        const who = `${one}, ${two}, ${together ? "together" : "one after the other"}`;
        expect({ who, answers }).toMatchObject({ answers: [{ status: 200 }, { status: 200 }] });
        const [first, second] = answers.map((answer) => mailCommandSchema.parse(answer.body).id);
        expect({ who, second }).toEqual({ who, second: first });
        const [mails] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mail.outbox_submissions
          WHERE draft_id = ${await internalId(draft)}::uuid`;
        expect({ who, mails: mails!.count }).toEqual({ who, mails: 1 });
      }
  });

  test("the same key with another text stays an error, and is no second mail", async () => {
    const draft = await newDraft(annas.browser);
    const key = crypto.randomUUID();
    const input = await sendInput(draft, key);
    expect((await call(annas["first program"], "POST", "/commands", input)).status).toBe(200);
    for (const by of Object.values(annas))
      expect(await call(by, "POST", "/commands", { ...input, body: "Another text" })).toMatchObject({
        status: 409,
        body: { code: "IDEMPOTENCY_CONFLICT" },
      });
    const other = await newDraft(annas.browser, "Another text");
    for (const by of Object.values(annas)) expect((await call(by, "POST", "/commands", await sendInput(other, key))).status).toBe(409);
    // Nobody else gets the mail of Anna as an answer.
    for (const by of [bens, own.signIn, object.signIn]) expect((await call(by, "POST", "/commands", input)).status).toBe(409);
    for (const by of Object.values(outside)) expect((await call(by, "POST", "/commands", input)).status).toBe(404);
    expect((await call(annas.browser, "GET", `/drafts/${other.id}`)).body).toMatchObject({ state: "draft" });
  });

  test("a scheduled mail names who ordered it, and the other sign-ins of the person and everybody who may edit take it back", async () => {
    const Scheduled = z.looseObject({
      items: z.array(z.looseObject({ id: z.string(), commandId: z.string(), scheduledBy: z.looseObject({ displayName: z.string() }) })),
    });
    const schedule = async (by: SignIn) => {
      const draft = await newDraft(by);
      const command = await send(by, draft);
      const { items } = Scheduled.parse((await call(annas.browser, "GET", "/scheduled-sends")).body);
      return { draft, scheduled: items.find((item) => item.commandId === command.id)! };
    };
    const { draft, scheduled } = await schedule(annas["first program"]);
    expect(scheduled.scheduledBy).toEqual({ kind: "service_account", displayName: "Anna Example via First program" });
    const readsOnly = (await programOf(anna, "Reads", ["read"])).signIn;
    const cancel = (by: SignIn, { id } = scheduled) => call(by, "POST", `/scheduled-sends/${id}/cancel`, { disposition: "draft" });
    expect((await cancel(readsOnly)).status).toBe(403);
    for (const by of Object.values(outside)) expect((await cancel(by)).status).toBe(404);
    expect(await cancel(annas.browser)).toMatchObject({ status: 200, body: { draftId: draft.id } });
    expect((await call(annas["second program"], "GET", `/drafts/${draft.id}`)).body).toMatchObject({ state: "draft" });
    // So does everybody else who may edit the mailbox.
    for (const [orders, cancels] of [
      [annas.browser, bens],
      [annas.browser, own.signIn],
      [annas.browser, object.signIn],
      [own.signIn, annas.browser],
    ] as const)
      expect(await cancel(cancels, (await schedule(orders)).scheduled)).toMatchObject({ status: 200 });
  });

  test("the browser undoes the move of a program, and a program that of the browser; nobody else does", async () => {
    const readsOnly = (await programOf(anna, "Reads", ["read"])).signIn;
    for (const [moves, undoes] of [
      ["first program", "browser"],
      ["browser", "first program"],
      ["first program", "second program"],
    ] as const) {
      const moved = await move(annas[moves]);
      for (const by of [bens, own.signIn, object.signIn, ...Object.values(outside)])
        expect({ moves, status: (await undo(by, moved)).status }).toEqual({ moves, status: 404 });
      expect((await undo(readsOnly, moved)).status).toBe(403);
      const answers = await Promise.all([undo(annas[undoes], moved), undo(annas[undoes], moved)]);
      for (const answer of answers) expect(answer).toMatchObject({ status: 200 });
      expect(await commandRow(moved.commandId)).toMatchObject({ state: "cancelled" });
      const entries = await sql<{ action: string; actor_id: string }[]>`SELECT action, actor_id FROM mail.activity_events
        WHERE command_id = ${moved.commandId}::uuid ORDER BY created_at, id`;
      const idOf = { browser: anna.id, "first program": firstProgram.id, "second program": secondProgram.id };
      expect(entries[0]!.actor_id).toBe(idOf[moves]);
      expect(entries.slice(1).map((entry) => entry.actor_id)).toEqual([idOf[undoes]]);
    }
    // The move of an account with rights of its own is not one of Anna.
    const moved = await move(own.signIn);
    for (const by of Object.values(annas)) expect((await undo(by, moved)).status).toBe(404);
    expect((await undo(own.signIn, moved)).status).toBe(200);
  });

  test("the history names who moved and who undid, also after the accounts are deleted", async () => {
    const mover = await programOf(anna, "Night shift");
    const undoer = await programOf(anna, "Day shift");
    const moved = await move(mover.signIn);
    expect((await undo(undoer.signIn, moved)).status).toBe(200);
    for (const { id } of [mover, undoer]) await deleteAccount(id);
    const { body } = await call(annas.browser, "GET", "/activity");
    const { items } = z
      .looseObject({
        items: z.array(z.looseObject({ commandId: z.string().nullish(), actor: z.looseObject({ displayName: z.string() }) })),
      })
      .parse(body);
    const names = items.filter((item) => JSON.stringify(item).includes(moved.commandId)).map((item) => item.actor.displayName);
    expect(names.toSorted()).toEqual(["Anna Example via Day shift", "Anna Example via Night shift"]);
  });

  /** Lets the time of a scheduled mail come. */
  const due = async (commandId: string) => {
    const [outbox] = await sql<{ id: string }[]>`UPDATE mail.outbox_submissions
      SET scheduled_at = now() - interval '1 second', undo_until = NULL WHERE command_id = ${commandId}::uuid RETURNING id`;
    return executeOutboxSubmission(outbox!.id);
  };
  const endKey = (credentialId: string) =>
    serviceAccountCredentials.revoke({ credentialId, system: { service: "mail", reason: "Test of stored commands" } });
  const disposable = async (sort: "program" | "own" | "object") => {
    const person = sort === "program" ? await addPerson() : anna;
    if (sort === "program") await grant({ type: "user", userId: person.id }, "write");
    const key =
      sort === "program"
        ? await programOf(person, "Newsletter of the week")
        : await keyOf(
            sort === "own"
              ? unwrap(await serviceAccounts.createOwnOfPerson({ name: "Weekly", userId: anna.id })).id
              : (await addCaller("object", { shortId: box }, { person: anna })).account!.id,
          );
    const access = sort === "program" ? null : await grant({ type: "service_account", serviceAccountId: key.id }, "write");
    return { person, key, access };
  };
  const ENDS = {
    "the key ended": ["program", "SIGN_IN_ENDED", ({ key }) => endKey(key.credentialId)],
    "the key ended, of an account with rights of its own": ["own", "SIGN_IN_ENDED", ({ key }) => endKey(key.credentialId)],
    "the account was disabled": ["program", "ACCOUNT_BLOCKED", ({ key }) => serviceAccounts.setStatus({ id: key.id, status: "disabled" })],
    "the account was deleted": ["program", "SIGN_IN_ENDED", ({ key }) => deleteAccount(key.id)],
    "the mailbox was taken from the person": [
      "program",
      "ACCESS_REVOKED",
      ({ person }) => sql`DELETE FROM auth.access WHERE user_id = ${person.id}::uuid`,
    ],
    "only View was left": [
      "program",
      "ACCESS_REVOKED",
      ({ person }) => sql`UPDATE auth.access SET permission = 'read' WHERE user_id = ${person.id}::uuid`,
    ],
    "the mailbox was taken from an account with rights of its own": [
      "own",
      "ACCESS_REVOKED",
      ({ key }) => sql`DELETE FROM auth.access WHERE service_account_id = ${key.id}::uuid`,
    ],
    "the mailbox was taken from its account": [
      "object",
      "ACCESS_REVOKED",
      ({ key }) => sql`DELETE FROM auth.access WHERE service_account_id = ${key.id}::uuid`,
    ],
  } satisfies Record<
    string,
    [
      "program" | "own" | "object",
      "SIGN_IN_ENDED" | "ACCOUNT_BLOCKED" | "ACCESS_REVOKED",
      (who: Awaited<ReturnType<typeof disposable>>) => PromiseLike<unknown>,
    ]
  >;

  for (const [why, [sort, code, ends]] of Object.entries(ENDS))
    test(`a stored command fails with a reason when ${why}, and the mail goes back to the drafts once`, async () => {
      const who = await disposable(sort);
      const subject = `Offer ${crypto.randomUUID()}`;
      const copies = async () =>
        (
          await sql<{ total: number; editable: number }[]>`
            SELECT count(*)::int AS total, count(*) FILTER (WHERE state = 'draft')::int AS editable
            FROM mail.drafts WHERE mailbox_id = ${mailboxId}::uuid AND subject = ${subject}`
        )[0];
      const draft = await newDraft(who.key.signIn, "With an attachment", subject);
      const upload = z.looseObject({ id: z.string() }).parse(
        (
          await call(who.key.signIn, "POST", `/drafts/${draft.id}/attachment-uploads`, {
            filename: "offer.txt",
            contentType: "text/plain",
            byteLength: 5,
          })
        ).body,
      );
      const path = `/drafts/${draft.id}/attachment-uploads/${upload.id}`;
      expect((await call(who.key.signIn, "PATCH", `${path}?offset=0`, new TextEncoder().encode("offer"))).status).toBe(200);
      const attached = Draft.parse((await call(who.key.signIn, "POST", `${path}/finalize`, { expectedRevision: draft.revision })).body);
      const mail = await send(who.key.signIn, attached);
      const moved = await move(who.key.signIn);
      await ends(who);

      expect(await copies()).toEqual({ total: 1, editable: 0 });
      expect(await due(mail.id)).toBe("failed");
      expect(await copies()).toEqual({ total: 1, editable: 1 });
      expect(await commandRow(mail.id)).toMatchObject({
        state: "failed",
        last_error_code: code,
        last_error_message: expect.stringMatching(/Sign in again|Ask an administrator|Ask somebody who manages/),
        provider_effect_started_at: null,
      });
      // A second run changes nothing.
      await due(mail.id);
      expect(await copies()).toEqual({ total: 1, editable: 1 });
      expect((await executeMutationCommand(moved.commandId)) ?? "failed").toBe("failed");
      expect(await commandRow(moved.commandId)).toMatchObject({ state: "failed", last_error_code: code, provider_effect_started_at: null });

      const back = await read(annas.browser, draft);
      expect(back).toMatchObject({ body: "With an attachment", attachments: [{ filename: "offer.txt" }] });
      // Anna goes on with it.
      const next = await change(annas.browser, back, "Sent by Anna");
      expect(next).toMatchObject({ status: 200 });
      await send(annas.browser, Draft.parse(next.body));
    });

  const refusalOf = async (commandId: string) => {
    const [stored] = await sql<StoredCommandAuthorization[]>`SELECT * FROM mail.commands WHERE id = ${commandId}::uuid`;
    return commandRefusal(stored!, "write");
  };

  test("the entry of the account of an object decides when it orders and when the command runs", async () => {
    const weekly = await keyOf((await addCaller("other object", { shortId: box }, { person: anna })).account!.id);
    const draft = await newDraft(annas.browser);
    const order = async () => (await call(weekly.signIn, "POST", "/commands", await sendInput(draft, crypto.randomUUID()))).status;
    expect(await order()).toBe(404);
    const entry = await grant({ type: "service_account", serviceAccountId: weekly.id }, "read");
    expect(await order()).toBe(403);
    const setEntry = (permission: "none" | "read" | "write") =>
      sql`UPDATE auth.access SET permission = ${permission}::auth.permission_level WHERE id = ${entry.id}::uuid`;
    await setEntry("write");
    const { id } = await send(weekly.signIn, draft);
    expect(await refusalOf(id)).toBeNull();
    for (const permission of ["read", "none"] as const) {
      await setEntry(permission);
      expect(await refusalOf(id)).toBe("ACCESS_REVOKED");
    }
  });

  test("a stored command does not run when its key has another limit now, also with a new entry on the mailbox", async () => {
    for (const sort of ["object", "other object", "organization"] as const) {
      const key = await keyOf((await addCaller(sort, { shortId: box }, { person: anna })).account!.id, ["mail:write"]);
      const entry = await grant({ type: "service_account", serviceAccountId: key.id }, "write");
      const draft = await newDraft(key.signIn);
      const { id } = await send(key.signIn, draft);
      expect(await refusalOf(id)).toBeNull();
      await sql`UPDATE auth.service_account_credentials SET scopes = NULL WHERE id = ${key.credentialId}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${entry.id}::uuid`;
      await grant({ type: "service_account", serviceAccountId: key.id }, "write");
      expect({ sort, refusal: await refusalOf(id) }).toEqual({ sort, refusal: "SIGN_IN_ENDED" });
      expect(await due(id)).toBe("failed");
      expect(await read(annas.browser, draft)).toMatchObject({ state: "draft" });
    }
  });

  test("a stored command of a key that works on may run", async () => {
    for (const by of [annas["first program"], own.signIn, object.signIn]) {
      const { id } = await send(by, await newDraft(by));
      expect(await refusalOf(id)).toBeNull();
    }
  });

  const http = capabilityHttp("mail", mailCapabilities);
  const capability = async (by: SignIn, path: string, headers: SignIn, body: BodyInit | null = null) => {
    const response = await http.request(`/api/capabilities/v1/${path}`, {
      method: "POST",
      headers: { ...by, "x-forwarded-for": uniqueCallerAddress(), ...headers },
      body,
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
  };
  const attach = (by: SignIn, draft: { id: string; revision: number }, key: string) =>
    capability(
      by,
      "actions/mail/draft.attachment.import.v1",
      { "content-type": "application/json", "idempotency-key": key },
      JSON.stringify({
        target: { type: "mail.mailbox", id: box },
        input: { draftId: draft.id, expectedRevision: draft.revision, file: { name: "scan.pdf", mediaType: "application/pdf", size: 3 } },
      }),
    );
  const transfer = (by: SignIn, verb: "write" | "status", stream: string) =>
    capability(by, `streams/${verb}`, { "x-cloud-stream-id": stream }, verb === "write" ? new Uint8Array([1, 2, 3]) : null);
  const attachments = async (draft: { id: string }) => (await read(annas.browser, draft)).attachments.length;

  for (const [begins, goesOn] of [
    ["browser", "first program"],
    ["first program", "browser"],
  ] as const)
    test(`an attachment begun with the ${begins} goes on with the ${goesOn}, and the request adds nothing twice`, async () => {
      const draft = await newDraft(annas.browser);
      const key = crypto.randomUUID();
      const begun = Prepared.parse((await attach(annas[begins], draft, key)).body);
      const again = Prepared.parse((await attach(annas[goesOn], draft, key)).body);
      expect(again.data.uploadId).toBe(begun.data.uploadId);
      const written = await transfer(annas[goesOn], "write", again.stream.id);
      expect(written).toMatchObject({ status: 200 });
      expect(await attachments(draft)).toBe(1);
      // The upload is done: the request once more, and a write with its reference, add nothing.
      for (const by of [annas[begins], annas[goesOn]]) {
        const done = Prepared.parse((await attach(by, draft, key)).body);
        expect(done.data.uploadId).toBe(begun.data.uploadId);
        expect(await transfer(by, "write", done.stream.id)).toEqual(written);
      }
      expect(await attachments(draft)).toBe(1);
    });

  test("nobody else goes on with the attachment of a person", async () => {
    const draft = await newDraft(annas.browser);
    const key = crypto.randomUUID();
    const begun = Prepared.parse((await attach(annas.browser, draft, key)).body);
    for (const by of [bens, own.signIn, object.signIn]) {
      expect(await transfer(by, "write", begun.stream.id)).toMatchObject({ status: 403 });
      const theirs = Prepared.parse((await attach(by, draft, key)).body);
      expect(theirs.data.uploadId).not.toBe(begun.data.uploadId);
    }
    const [reads, writes] = [await programOf(anna, "Reads", ["read"]), await programOf(anna, "Writes", ["read", "write"])];
    for (const by of [reads.signIn, writes.signIn]) {
      expect(await transfer(by, "write", begun.stream.id)).toMatchObject({ status: 403 });
      const asked = await attach(by, draft, key);
      expect(asked.status).toBeGreaterThanOrEqual(400);
      expect(asked.body).not.toHaveProperty("stream");
    }
    expect(await attachments(draft)).toBe(0);
  });
});
