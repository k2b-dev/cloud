import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { type Result, unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { presentMailEvents } from "../frontend/_components/mail-events-presentation";
import { migrate } from "../migrate";
import {
  getMailboxAccess,
  grantMailboxAccess,
  grantMailboxAccessAsPlatformAdmin,
  isCurrentPlatformAdmin,
  listMailboxAccess,
  revokeMailboxAccess,
  updateMailboxAccess,
} from "./access";
import { accountSorts, type Caller, type Person, SORTS } from "./account-sorts.test-fixture";
import * as collaboration from "./collaboration";
import { getConversationKeep, keepConversation } from "./conversation-keeps";
import { listFocusConversations } from "./focus";
import { exportKeptConversations, getKeptConversation, listKeptConversations } from "./kept-conversations";
import { mailLiveChannels } from "./live-channels";
import { getMailboxViewPreference, listMailboxPreferences, setMailboxPreference, setMailboxViewPreference } from "./mailbox-preferences";
import { createMailbox, deleteMailbox } from "./mailboxes";
import { listConversations } from "./messages";
import { createSavedConversationView, listSavedConversationViews } from "./saved-views";

suiteFor(
  "database",
  "nats",
  "valkey",
)("sharing a mailbox with service accounts", () => {
  const { addPerson, addCaller, addMailbox, assign, cleanUp } = accountSorts("mail-sharing");
  type Mailbox = Awaited<ReturnType<typeof addMailbox>>;

  beforeAll(migrate);
  afterAll(cleanUp);

  const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code);
  /** Creating a mailbox needs a provider; the test needs only its first manager. */
  const manages = async (person: Person, mailbox: Mailbox) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${person.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox.id}::uuid, ${row!.id}::uuid)`;
    return row!.id;
  };
  /** A mailbox that Anna and a colleague manage, and Anna's own account. */
  const shared = async () => {
    const mailbox = await addMailbox("Team", ["mine", "theirs"]);
    const colleague = await addPerson();
    await manages(colleague, mailbox);
    const own = await addCaller("own", mailbox);
    const anna = own.person;
    const basis = await manages(anna, mailbox);
    return { mailbox, colleague, own, anna, basis };
  };
  const add = (by: Person, mailbox: Mailbox, caller: Caller, permission: "read" | "write" | "admin", scope?: "assigned") =>
    grantMailboxAccess({ context: by.context, mailboxId: mailbox.id, principal: caller.principal, permission, scope });
  const access = async (caller: Caller, mailbox: Mailbox) => {
    const found = await getMailboxAccess(caller.signIn(), mailbox.id);
    // The live connection decides for many readers at once and has to agree.
    const live = await mailLiveChannels.mailbox.authorize(mailbox.id, [{ ...caller.signIn(), id: "viewer", scopes: [] }]);
    expect(live.has("viewer")).toBe(found?.scope === "mailbox");
    return found ? `${found.scope} ${found.permission}` : "none";
  };
  const entry = async (by: Person, mailbox: Mailbox, caller: Caller) =>
    unwrap(await listMailboxAccess(by.context, mailbox.id)).find(
      ({ principal }) => principal.type === "service_account" && principal.serviceAccountId === caller.id,
    );
  const audited = async (action: string, accessId: string) => {
    const [row] = await sql<{ metadata: Record<string, unknown> }[]>`SELECT metadata FROM audit.events
      WHERE action = ${action} AND metadata->>'accessId' = ${accessId} ORDER BY created_at DESC LIMIT 1`;
    return row?.metadata;
  };

  test("an own account loses its access with the 'Manage' of its person, and gets it back", async () => {
    for (const scope of [undefined, "assigned"] as const) {
      const { mailbox, colleague, own, basis } = await shared();
      const granted = unwrap(await add(own.person, mailbox, own, "write", scope));
      expect(granted.atRest).toBeUndefined();
      const full = scope ? "assigned write" : "mailbox write";
      expect(await access(own, mailbox)).toBe(full);

      const change = (permission: "read" | "write" | "admin", to?: "mailbox" | "assigned") =>
        updateMailboxAccess({ context: colleague.context, mailboxId: mailbox.id, accessId: basis, permission, scope: to });
      for (const [permission, to] of [
        ["write", undefined],
        ["read", "assigned"],
      ] as const) {
        unwrap(await change(permission, to));
        expect(await access(own, mailbox)).toBe("none");
        expect(await entry(colleague, mailbox, own)).toMatchObject({ id: granted.id, atRest: true });
        expect(await audited("mail.mailbox.access.update", basis)).toMatchObject({ dependentAccessIds: [granted.id] });
      }
      unwrap(await change("admin", "mailbox"));
      expect(await access(own, mailbox)).toBe(full);
      expect((await entry(colleague, mailbox, own))?.atRest).toBeUndefined();

      unwrap(await revokeMailboxAccess({ context: colleague.context, mailboxId: mailbox.id, accessId: basis }));
      expect(await access(own, mailbox)).toBe("none");
      expect(await entry(colleague, mailbox, own)).toBeUndefined();
      expect(await audited("mail.mailbox.access.revoke", basis)).toMatchObject({ dependentAccessIds: [granted.id] });
    }
  });

  test("a change to 'Manage' tells the open connections of the accounts that rest on it", async () => {
    const { mailbox, colleague, own, basis } = await shared();
    unwrap(await add(own.person, mailbox, own, "write"));
    const events = async () => {
      const rows = await sql<{ payload: unknown }[]>`SELECT payload FROM events.outbox WHERE payload::text LIKE ${`%${own.id}%`}`;
      return rows.length;
    };
    const told = async (change: () => Promise<Result<unknown>>) => {
      const before = await events();
      unwrap(await change());
      expect(await events()).toBeGreaterThan(before);
    };
    const params = { context: colleague.context, mailboxId: mailbox.id, accessId: basis };
    await told(() => updateMailboxAccess({ ...params, permission: "write" }));
    await told(() => updateMailboxAccess({ ...params, permission: "admin" }));
    await told(() => revokeMailboxAccess(params));
  });

  test("only 'Manage' of the whole mailbox carries the grant of an own account", async () => {
    const mailbox = await addMailbox("Team", ["mine"]);
    const colleague = await addPerson();
    await manages(colleague, mailbox);
    const admin = await addPerson({ admin: true });
    expect(await isCurrentPlatformAdmin(admin.context)).toBe(true);
    const own = await addCaller("own", mailbox);
    const person: Caller = { ...own, principal: { type: "user", userId: own.person.id } };
    expect(code(await add(colleague, mailbox, own, "read"))).toBe("ACCOUNT_OWNER_DOES_NOT_MANAGE");
    const levels = unwrap(await add(colleague, mailbox, person, "write", "assigned"));
    expect(code(await add(colleague, mailbox, own, "read", "assigned"))).toBe("ACCOUNT_OWNER_DOES_NOT_MANAGE");
    unwrap(
      await updateMailboxAccess({
        context: colleague.context,
        mailboxId: mailbox.id,
        accessId: levels.id,
        permission: "write",
        scope: "mailbox",
      }),
    );
    expect(code(await add(colleague, mailbox, own, "read"))).toBe("ACCOUNT_OWNER_DOES_NOT_MANAGE");
    const byAdmin = { context: admin.context, mailboxId: mailbox.id, principal: own.principal, permission: "read" as const };
    expect(code(await grantMailboxAccessAsPlatformAdmin(byAdmin))).toBe("ACCOUNT_OWNER_DOES_NOT_MANAGE");
    // An account of a person who administers Cloud is no exception.
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, owned_by_user_id, account_access)
      VALUES (${`Admin ${mailbox.shortId}`}, NULL, ${admin.id}::uuid, 'own') RETURNING id`;
    const ofAdmin = { type: "service_account" as const, serviceAccountId: row!.id };
    expect(code(await grantMailboxAccessAsPlatformAdmin({ ...byAdmin, principal: ofAdmin }))).toBe("ACCOUNT_OWNER_DOES_NOT_MANAGE");
    await sql`DELETE FROM auth.service_accounts WHERE id = ${row!.id}::uuid`;

    unwrap(await updateMailboxAccess({ context: colleague.context, mailboxId: mailbox.id, accessId: levels.id, permission: "admin" }));
    expect(code(await add(own.person, mailbox, own, "admin"))).toBe("BAD_INPUT");
    expect(code(await add(own.person, mailbox, own, "read"))).toBe("ok");
  });

  test("adding an own account again renews an entry at rest, also with another scope, and leaves one that counts alone", async () => {
    const { mailbox, colleague, own, anna, basis } = await shared();
    const granted = unwrap(await add(anna, mailbox, own, "read"));
    expect(code(await add(anna, mailbox, own, "write"))).toBe("CONFLICT");
    unwrap(await updateMailboxAccess({ context: colleague.context, mailboxId: mailbox.id, accessId: basis, permission: "write" }));
    expect(code(await add(colleague, mailbox, own, "write"))).toBe("ACCOUNT_OWNER_DOES_NOT_MANAGE");

    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, provider, name)
      VALUES (${`mail-sharing-${mailbox.shortId}`}, 'local', 'Managers') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna.id}::uuid, ${group!.id}::uuid)`;
    unwrap(
      await grantMailboxAccess({
        context: colleague.context,
        mailboxId: mailbox.id,
        principal: { type: "group", groupId: group!.id },
        permission: "admin",
      }),
    );
    // Now she manages it through the group. The old basis does not come back by itself.
    expect(await access(own, mailbox)).toBe("none");
    const renewed = unwrap(await add(anna, mailbox, own, "write", "assigned"));
    expect(renewed).toMatchObject({ id: granted.id, permission: "write", scope: "assigned" });
    expect(renewed.atRest).toBeUndefined();
    expect(await access(own, mailbox)).toBe("assigned write");
    expect(await audited("mail.mailbox.access.grant", granted.id)).toMatchObject({ renewed: true, scope: "assigned" });
    await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
    expect(await access(own, mailbox)).toBe("none");
    expect(await entry(colleague, mailbox, own)).toBeUndefined();
  });

  test("neither an own account nor an account of an object counts as the last manager", async () => {
    const mailbox = await addMailbox("Team", []);
    const own = await addCaller("own", mailbox);
    const anna = own.person;
    const basis = await manages(anna, mailbox);
    unwrap(await add(anna, mailbox, own, "write"));
    const object = await addCaller("object", mailbox);
    unwrap(await add(anna, mailbox, object, "admin"));
    expect(await access(object, mailbox)).toBe("mailbox admin");
    const other = await addMailbox("Other", []);
    await manages(anna, other);
    expect(code(await add(anna, other, object, "admin"))).toBe("ACCOUNT_MANAGES_ONLY_ITS_OBJECT");
    const params = { context: anna.context, mailboxId: mailbox.id, accessId: basis };
    expect(code(await revokeMailboxAccess(params))).toBe("LAST_MANAGER");
    expect(code(await updateMailboxAccess({ ...params, permission: "write" }))).toBe("LAST_MANAGER");
    const organization = await addCaller("organization", mailbox);
    unwrap(await add(anna, mailbox, organization, "admin"));
    expect(code(await updateMailboxAccess({ ...params, permission: "write" }))).toBe("ok");
  });

  test("no account with rights of its own creates a mailbox, and 'read write' does not delete one", async () => {
    for (const sort of SORTS) {
      const mailbox = await addMailbox(`Delete ${sort}`, []);
      await manages(await addPerson(), mailbox);
      const caller = await addCaller(sort, mailbox);
      const created = await createMailbox(caller.signIn(), { name: `Created ${mailbox.shortId}` });
      const ofPerson = sort === "person" || sort === "owner";
      expect(`${sort} ${created.ok}`).toBe(`${sort} ${ofPerson}`);
      if (created.ok) await sql`DELETE FROM mail.mailboxes WHERE id = ${created.data.id}::uuid`;
      if (!ofPerson && sort !== "object" && sort !== "organization" && sort !== "agent") continue;
      const manager = await addPerson();
      await manages(manager, mailbox);
      unwrap(await add(manager, mailbox, caller, "admin"));
      if (sort !== "person")
        for (const scopes of [["read"], ["read", "write"]])
          expect(`${sort} ${code(await deleteMailbox(caller.signIn(scopes), mailbox.id))}`).toBe(`${sort} FORBIDDEN`);
      unwrap(await deleteMailbox(caller.signIn(), mailbox.id));
    }
  });

  test("hidden and pinned mailboxes, saved views and Mine: the person's for all their rights, its own for an own account", async () => {
    const { mailbox, own, anna } = await shared();
    unwrap(await add(anna, mailbox, own, "write"));
    // The same person in the browser and in a program with all rights.
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES (${`Key ${mailbox.shortId}`}, 'user_delegated', ${anna.id}::uuid) RETURNING id`;
    const key = (await serviceAccounts.get({ id: row!.id }))!;
    if (anna.context.actor.kind !== "user") throw new Error("Missing person");
    const program = {
      actor: {
        kind: "service_account" as const,
        serviceAccount: key,
        delegatedUser: anna.context.actor.user,
        scopes: [],
        unscoped: true as const,
        credentialId: crypto.randomUUID(),
      },
      accessSubject: { type: "user" as const, userId: anna.id, delegatedByServiceAccountId: key.id },
    };
    const account = own.signIn();
    await assign(mailbox.conversations[0]!.id, { principal: { type: "user", userId: anna.id } });
    await assign(mailbox.conversations[1]!.id, own);

    const mine = async (context: typeof account) =>
      unwrap(await listFocusConversations({ context, view: "mine" })).items.map((item) => item.id);
    expect(await mine(anna.context)).toEqual([mailbox.conversations[0]!.id]);
    expect(await mine(program)).toEqual([mailbox.conversations[0]!.id]);
    expect(await mine(account)).toEqual([mailbox.conversations[1]!.id]);

    unwrap(await setMailboxPreference(program, mailbox.id, { pinned: true }));
    unwrap(await setMailboxPreference(account, mailbox.id, { hidden: true }));
    expect(await listMailboxPreferences(program)).toEqual(await listMailboxPreferences(anna.context));
    expect(await listMailboxPreferences(anna.context)).toMatchObject({ pinnedMailboxIds: [mailbox.id], hiddenMailboxIds: [] });
    expect(await listMailboxPreferences(account)).toMatchObject({ pinnedMailboxIds: [], hiddenMailboxIds: [mailbox.id] });

    const input = { scope: "private" as const, name: "Open", filter: { expression: { type: "all" as const }, sort: "newest" as const } };
    const views = async (context: typeof account) =>
      unwrap(await listSavedConversationViews({ context, mailboxId: mailbox.id })).map((view) => view.id);
    const ofPerson = unwrap(await createSavedConversationView({ context: program, mailboxId: mailbox.id, input }));
    expect(ofPerson.ownerUserId).toBe(anna.id);
    expect(code(await createSavedConversationView({ context: anna.context, mailboxId: mailbox.id, input }))).toBe("CONFLICT");
    const ofAccount = unwrap(await createSavedConversationView({ context: account, mailboxId: mailbox.id, input }));
    expect(ofAccount.ownerUserId).toBeNull();
    expect(code(await createSavedConversationView({ context: account, mailboxId: mailbox.id, input }))).toBe("CONFLICT");
    expect(await views(anna.context)).toEqual([ofPerson.id]);
    expect(await views(program)).toEqual([ofPerson.id]);
    expect(await views(account)).toEqual([ofAccount.id]);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${key.id}::uuid`;
    expect(await views(anna.context)).toEqual([ofPerson.id]);
  });

  test("comments, the activity list and a kept conversation name an account after it was deleted", async () => {
    const { mailbox, own, anna } = await shared();
    unwrap(await add(anna, mailbox, own, "write"));
    const organization = await addCaller("organization", mailbox);
    unwrap(await add(anna, mailbox, organization, "write"));
    const code = await addCaller("code", mailbox);
    unwrap(await add(anna, mailbox, code, "write"));
    const [conversation, second] = mailbox.conversations;
    const params = { mailboxId: mailbox.id, conversationId: conversation!.id };
    for (const caller of [own, organization])
      unwrap(await collaboration.createConversationComment({ ...params, context: caller.signIn(), input: { body: "Counted" } }));
    unwrap(
      await collaboration.createConversationComment({ ...params, context: code.signIn(["read", "write"]), input: { body: "Counted" } }),
    );
    unwrap(await keepConversation({ ...params, context: organization.signIn() }));
    unwrap(await keepConversation({ ...params, conversationId: second!.id, context: own.signIn() }));

    const reader = await addCaller("person", mailbox);
    unwrap(await add(anna, mailbox, reader, "read"));
    const names = async (context: Person["context"]) => {
      const comments = unwrap(await collaboration.listConversationComments({ ...params, context })).items;
      const activity = unwrap(await collaboration.listActivity({ ...params, context })).items;
      const keeps = await Promise.all(
        [conversation!, second!].map(async ({ id }) => unwrap(await getConversationKeep({ ...params, context, conversationId: id }))),
      );
      const written = new Map(comments.map(({ author }) => [author.id, author.displayName]));
      for (const { actor } of activity) if (actor.id && written.has(actor.id)) expect(actor.displayName).toBe(written.get(actor.id)!);
      expect(keeps.map((keep) => keep?.keptBy.displayName)).toEqual([written.get(organization.id), written.get(own.id)]);
      return [own, organization, code].map(({ id }) => written.get(id));
    };
    const ownName = `Anna Example via ${own.account!.name}`;
    // No application is registered here. Otherwise the last one says "Code of a mailbox".
    const before = [ownName, organization.account!.name, "Code of a resource"];
    expect(await names(reader.signIn())).toEqual(before);
    for (const { id } of [own, organization]) unwrap(await serviceAccounts.delete({ id }));
    expect(await names(reader.signIn())).toEqual(before);
    // Nobody sees the technical name of Code.
    expect((await names(anna.context))[2]).not.toContain(mailbox.shortId);
  });

  test("the list of events says the same about an assignment after the account or the person was deleted", async () => {
    const { mailbox, own, anna } = await shared();
    const colleague = await addCaller("person", mailbox);
    const accounts = [own, await addCaller("organization", mailbox), await addCaller("object", mailbox)];
    const leaving = await addCaller("person", mailbox);
    // Everybody else here has the same name.
    await sql`UPDATE auth.users SET display_name = 'Mira Example' WHERE id = ${leaving.id}::uuid`;
    for (const caller of [colleague, ...accounts, leaving]) unwrap(await add(anna, mailbox, caller, "write"));
    const change = async (caller: Caller, mode: "add" | "remove") =>
      unwrap(
        await collaboration.applyConversationAssignments({
          context: anna.context,
          mailboxId: mailbox.id,
          conversationIds: [mailbox.conversations[0]!.shortId],
          assigneeUserIds: [caller.id],
          mode,
        }),
      );
    // Somebody stays assigned, because a conversation without anybody has a sentence without a name.
    await change(colleague, "add");
    for (const caller of [...accounts, leaving]) {
      await change(caller, "add");
      await change(caller, "remove");
    }
    const sentences = async (locale: "en" | "de") => {
      const { items } = unwrap(await collaboration.listActivity({ context: { ...anna.context, locale }, mailboxId: mailbox.id }));
      return presentMailEvents(items, {
        locale,
        currentUserId: anna.id,
        dateConfig: { timeZone: "UTC", locale },
        now: new Date("2026-11-03T12:00:00.000Z"),
        tagName: () => undefined,
      })
        .reverse()
        .slice(1)
        .map((row) => `${row.icon} ${row.before}${row.subject}${row.after}`);
    };
    const expected = (names: string[], { to, from }: Record<"to" | "from", (name: string) => string>) =>
      names.flatMap((name) => [`ti ti-user-share ${to(name)}mine`, `ti ti-user-minus ${from(name)}mine`]);
    const en = { to: (name: string) => `Assigned to ${name}: `, from: (name: string) => `Removed ${name} from ` };
    const de = { to: (name: string) => `Zugewiesen an ${name}: `, from: (name: string) => `Zuweisung für ${name} aufgehoben in ` };
    const [ownName, ...others] = accounts.map(({ account }) => account!.name);
    const before = await sentences("en");
    expect(before).toEqual(expected([`Anna Example via ${ownName}`, ...others, "Mira Example"], en));

    for (const { id } of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    expect(await sentences("en")).toEqual(before);
    // Cloud keeps no name of a deleted person. The sentence stays, in the language of the reader.
    await sql`DELETE FROM auth.users WHERE id = ${leaving.id}::uuid`;
    expect(await sentences("en")).toEqual(expected([`Anna Example via ${ownName}`, ...others, "Unknown person"], en));
    expect(await sentences("de")).toEqual(expected([`Anna Example über ${ownName}`, ...others, "Unbekannte Person"], de));
  });

  test("the administration of kept conversations names an account the same everywhere, also after it was deleted", async () => {
    const mailbox = await addMailbox("Kept", ["own", "organization", "code"]);
    const own = await addCaller("own", mailbox);
    const anna = own.person;
    await manages(anna, mailbox);
    const keepers = [own, await addCaller("organization", mailbox), await addCaller("code", mailbox)];
    for (const [index, keeper] of keepers.entries()) {
      unwrap(await add(anna, mailbox, keeper, "write"));
      const context = keeper.signIn(["read", "write"]);
      unwrap(await keepConversation({ context, mailboxId: mailbox.id, conversationId: mailbox.conversations[index]!.id }));
    }
    const admin = await addPerson({ admin: true });
    // Somebody who administers Cloud reads and exports with a program.
    const program = await addCaller("owner", mailbox, { admin: true });
    const programName = `Anna Example via ${program.account!.name}`;
    const refs = mailbox.conversations.map(({ id }) => ({ mailboxId: mailbox.id, conversationId: id }));
    const exported = await new Response(unwrap(await exportKeptConversations(program.signIn(), refs))).json();
    expect(exported.exportedBy).toEqual({ label: programName });
    expect(unwrap(await getKeptConversation(program.signIn(), refs[0]!)).document.exportedBy).toEqual({ label: programName });

    const expected = [`Anna Example via ${own.account!.name}`, keepers[1]!.account!.name, "Code of a resource"];
    const check = async () => {
      const listed = unwrap(await listKeptConversations(admin.context, { limit: 50 })).items;
      for (const [index, ref] of refs.entries()) {
        const { document, history } = unwrap(await getKeptConversation(admin.context, ref));
        const did = (action: string) => history.filter((entry) => entry.action === action).map((entry) => entry.actor.label);
        expect(listed.find((item) => item.conversationId === ref.conversationId)?.keptBy.displayName).toBe(expected[index]!);
        expect(document.conversations[0]?.keep.keptBy.displayName).toBe(expected[index]!);
        expect(did("mail.conversation.keep")).toEqual([expected[index]!]);
        expect(did("mail.conversation.keep.export")).toEqual([programName]);
        expect(did("mail.conversation.keep.view")).toContain("Anna Example");
      }
    };
    await check();
    for (const { account } of [...keepers, program]) await sql`DELETE FROM auth.service_accounts WHERE id = ${account!.id}::uuid`;
    await check();
    // The accounts of a person go with the person. The sign-in name in the entry still says who it was.
    await sql`DELETE FROM auth.users WHERE id = ${program.person.id}::uuid`;
    const { history } = unwrap(await getKeptConversation(admin.context, refs[0]!));
    const { user } = program.person.context.actor as { user: { uid: string } };
    expect(history.find((entry) => entry.action === "mail.conversation.keep.export")?.actor.label).toBe(user.uid);
  });

  test("an own account with assigned conversations keeps its view when somebody else loses access", async () => {
    const { mailbox, colleague, own, anna } = await shared();
    unwrap(await add(anna, mailbox, own, "read", "assigned"));
    await assign(mailbox.conversations[0]!.id, own);
    unwrap(await setMailboxViewPreference(own.signIn(), mailbox.id, { large: "split" }));
    const leaving = await addCaller("person", mailbox);
    const { id } = unwrap(await add(anna, mailbox, leaving, "read"));
    unwrap(await revokeMailboxAccess({ context: colleague.context, mailboxId: mailbox.id, accessId: id }));
    expect(unwrap(await getMailboxViewPreference(own.signIn(), mailbox.id)).large).toBe("split");
    expect(unwrap(await listConversations({ context: own.signIn(), mailboxId: mailbox.id })).items.map((item) => item.id)).toEqual([
      mailbox.conversations[0]!.id,
    ]);
  });

  test("the account of a person is offered only to its owner, to a program with all rights of the owner, and to the account itself", async () => {
    const { mailbox, colleague: manager, own, anna } = await shared();
    const program = await addCaller("owner", mailbox, { person: anna });
    const [editor, reader] = [await addCaller("person", mailbox), await addCaller("person", mailbox)];
    const administrator = await addCaller("person", mailbox, { admin: true });
    for (const [caller, permission] of [
      [editor, "write"],
      [reader, "read"],
      [administrator, "write"],
    ] as const)
      unwrap(await add(anna, mailbox, caller, permission));
    const groupName = `Group ${crypto.randomUUID()}`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
      VALUES (${crypto.randomUUID()}, ${groupName}, 'local') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${editor.id}::uuid, ${group!.id}::uuid)`;
    unwrap(
      await grantMailboxAccess({
        context: anna.context,
        mailboxId: mailbox.id,
        principal: { type: "group", groupId: group!.id },
        permission: "write",
      }),
    );

    const offered = async (context: Person["context"]) => {
      const params = { context, mailboxId: mailbox.id };
      const drag = await collaboration.listDropAssignees(params);
      return {
        list: unwrap(await collaboration.listAssignableUsers(params)),
        name: unwrap(await collaboration.listAssignableUsers({ ...params, search: own.account!.name })),
        group: unwrap(await collaboration.listAssignableUsers({ ...params, search: groupName })),
        drag: drag.ok ? drag.data : { people: [], more: drag.error.code },
      };
    };
    const has = (users: readonly { id: string }[]) => users.some(({ id }) => id === own.id);
    const others = [editor, reader, administrator].map((caller) => caller.signIn()).concat(manager.context);
    const before = await Promise.all(others.map(offered));
    expect(before[0]!.group.map(({ id }) => id)).toEqual([editor.id]);

    for (const [permission, scope] of [
      ["read", "assigned"],
      ["write", undefined],
    ] as const) {
      const granted = unwrap(await add(anna, mailbox, own, permission, scope));
      for (const context of [anna.context, program.signIn()]) {
        const answer = await offered(context);
        expect([has(answer.list), has(answer.name), has(answer.group), has(answer.drag.people)]).toEqual([true, true, false, true]);
      }
      // Nothing tells the others about it, also not the number of hits.
      expect(await Promise.all(others.map(offered))).toEqual(before);
      if (scope) unwrap(await revokeMailboxAccess({ context: anna.context, mailboxId: mailbox.id, accessId: granted.id }));
    }
    const self = await offered(own.signIn());
    expect([has(self.list), has(self.name), has(self.group), has(self.drag.people)]).toEqual([true, true, false, true]);
    // "Assign to me" of the account itself.
    expect(
      unwrap(await collaboration.listAssignableUsers({ context: own.signIn(), mailboxId: mailbox.id, self: true })).map(({ id }) => id),
    ).toEqual([own.id]);

    // Whoever sees the conversation reads the name, and a changed list keeps the account.
    const [conversation] = mailbox.conversations;
    await assign(conversation!.id, own);
    const params = { context: editor.signIn(), mailboxId: mailbox.id, conversationId: conversation!.id };
    const assigned = async () => {
      const state = unwrap(await collaboration.getConversationCollaboration(params));
      return { revision: state.revision, names: state.assignees.map(({ displayName }) => displayName).sort() };
    };
    const accountName = own.account!.name;
    const change = async (assigneeUserIds: string[]) =>
      unwrap(
        await collaboration.applyConversationCollaboration({
          ...params,
          input: { expectedRevision: (await assigned()).revision, assigneeUserIds },
        }),
      );
    expect((await assigned()).names).toEqual([accountName]);
    await change([own.id, editor.id]);
    expect((await assigned()).names).toEqual(["Anna Example", accountName].sort());
    // Undo of a removal.
    await change([editor.id]);
    expect((await assigned()).names).toEqual(["Anna Example"]);
    await change([editor.id, own.id]);
    for (const [mode, names] of [
      ["remove", [accountName]],
      ["add", ["Anna Example", accountName].sort()],
    ] as const) {
      unwrap(
        await collaboration.applyConversationAssignments({
          context: params.context,
          mailboxId: mailbox.id,
          conversationIds: [conversation!.shortId],
          assigneeUserIds: [editor.id],
          mode,
        }),
      );
      expect((await assigned()).names).toEqual([...names]);
    }
    await sql`DELETE FROM auth.access WHERE group_id = ${group!.id}::uuid`;
    await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
  });

  test("a conversation can be assigned to an own account while its access counts", async () => {
    const { mailbox, colleague, own, basis } = await shared();
    const eligible = async () =>
      (await collaboration.listEligibleAssignees({ mailboxId: mailbox.id, userIds: [own.id] })).map(({ id, type }) => ({ id, type }));
    expect(await eligible()).toEqual([]);
    unwrap(await add(own.person, mailbox, own, "read", "assigned"));
    expect(await eligible()).toEqual([{ id: own.id, type: "service_account" }]);
    unwrap(await updateMailboxAccess({ context: colleague.context, mailboxId: mailbox.id, accessId: basis, permission: "write" }));
    expect(await eligible()).toEqual([]);
  });
});
