import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type Result, unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import {
  getMailboxAccess,
  grantMailboxAccess,
  lookupManagedMailboxOwners,
  managedMailboxOwners,
  readableMailboxPrincipals,
} from "./access";
import { accountSorts, type Caller, type Scopes, SORTS, type Sort } from "./account-sorts.test-fixture";
import type { MailRequestContext } from "./auth";
import { listEligibleAssignees } from "./collaborators";
import { listFocusConversations, listMailboxCounts } from "./focus";
import { mailLiveChannels } from "./live-channels";
import { deleteMailbox, listDeletedMailboxes, listMailboxes, writableMailboxForNewMail } from "./mailboxes";
import { getConversationViewCounts, getMessage, listConversationMessages, listConversations } from "./messages";
import { searchMessages } from "./search";
import { listMessageActionStates } from "./search-actions";

/** Mine is assigned to the caller, theirs is not. */
const SUBJECTS = ["mine", "theirs"] as const;
const LEVELS = ["none", "assigned", "edit", "manage"] as const;
type Level = (typeof LEVELS)[number];

/** Each cell of the table: a sign-in without limits, then `read`, `read write`, and one that opens nothing in Mail. */
const SIGN_INS: readonly Scopes[] = [null, ["read"], ["read", "write"], ["openid"]];

suiteFor(
  "database",
  "nats",
  "valkey",
)("who sees what in Mail", () => {
  const { addPerson, addCaller, addMailbox, assign, cleanUp } = accountSorts("mail-visibility");
  type Mailbox = Awaited<ReturnType<typeof addMailbox>>;

  beforeAll(migrate);
  afterAll(cleanUp);

  const value = <T>(result: Result<T>): T | null => {
    if (result.ok) return result.data;
    // Nobody learns whether something they cannot see exists.
    expect([403, 404]).toContain(result.error.status);
    return null;
  };

  /** What this sign-in finds in `mailbox` in every way that Mail offers. All of them have to agree. */
  const answers = async (context: MailRequestContext, mailbox: Mailbox, gone: Mailbox): Promise<string> => {
    const params = { context, mailboxId: mailbox.id };
    const subjects = (items: readonly { id: string }[] | undefined, key: "id" | "messageId" = "id") =>
      mailbox.conversations.filter((one) => items?.some((item) => item.id === one[key])).map((one) => one.subject);
    const access = await getMailboxAccess(context, mailbox.id);
    const listed = unwrap(await listMailboxes(context)).find((one) => one.id === mailbox.id);
    expect(listed?.accessScope ?? null).toBe(access?.scope ?? null);

    const seen = subjects(value(await listConversations(params))?.items);
    const request = { expression: { type: "all" as const }, sort: "newest" as const, limit: 50 };
    expect(subjects(value(await searchMessages({ ...params, request }))?.items, "messageId")).toEqual(seen);
    // Every way to ask for a conversation or a message answers for exactly the ones in the list.
    for (const one of mailbox.conversations) {
      const visible = seen.includes(one.subject);
      const expression = { type: "text" as const, field: "body" as const, query: one.subject, match: "words" as const };
      const found = value(await searchMessages({ ...params, request: { ...request, expression } }));
      expect(subjects(found?.items, "messageId")).toEqual(visible ? [one.subject] : []);
      expect(value(await getMessage({ ...params, messageId: one.messageId }))?.subject ?? null).toBe(visible ? one.subject : null);
      const messages = value(await listConversationMessages({ ...params, conversationId: one.id }));
      expect(messages !== null).toBe(visible);
    }
    expect(value(await getConversationViewCounts(params))?.recently_active ?? 0).toBe(seen.length);
    const counts = value(await listMailboxCounts(context))?.find((row) => row.mailboxId === mailbox.id);
    expect([counts?.unread ?? 0, counts?.needsAction ?? 0]).toEqual([seen.length, seen.length]);
    const mine = value(await listFocusConversations({ context, view: "mine" }));
    expect(subjects(mine?.items)).toEqual(seen.filter((subject) => subject === "mine"));

    // The live connection: the keys it follows, and whether each of them is still open for it at the next check.
    const viewer = { ...context, id: "viewer", scopes: [] };
    const keys = await mailLiveChannels.mailbox.keys({ mailbox: mailbox.shortId }, viewer);
    expect(keys !== null).toBe(access !== null);
    for (const key of [mailbox.id, `${mailbox.id}:assigned`, ...(keys ?? [])])
      expect((await mailLiveChannels.mailbox.authorize(key, [viewer])).has("viewer")).toBe(keys?.includes(key) ?? false);
    // Only this key names conversations of others.
    expect(keys?.includes(mailbox.id) ?? false).toBe(access?.scope === "mailbox");

    // What a program can choose from, and what it may act on.
    const may = (needed: "write" | "admin") => access?.permission === "admin" || access?.permission === needed;
    const managed = access?.scope === "mailbox" && may("admin") ? [mailbox.id] : [];
    expect((await managedMailboxOwners([mailbox.shortId], context)).map((one) => one.id)).toEqual(managed);
    expect((await lookupManagedMailboxOwners(mailbox.shortId, context)).map((one) => one.id)).toEqual(managed);
    const writable = access?.scope === "mailbox" && may("write") ? mailbox.id : null;
    expect(unwrap(await writableMailboxForNewMail(context, mailbox.id))?.id ?? null).toBe(writable);
    const actions = await listMessageActionStates(
      context,
      mailbox.conversations.map((one) => one.messageId),
    );
    expect(actions.map((one) => one.subject).sort()).toEqual(may("write") ? [...seen].sort() : []);

    const deleted = unwrap(await listDeletedMailboxes(context)).items.some((one) => one.id === gone.id);
    expect(listed?.permission ?? "none").toBe(access?.permission ?? "none");
    return `${access?.permission ?? "none"}: ${seen.join(" ") || "nothing"}${deleted ? ", deleted" : ""}`;
  };

  const GRANTS = {
    assigned: { permission: "read", scope: "assigned" },
    edit: { permission: "write", scope: "mailbox" },
    manage: { permission: "admin", scope: "mailbox" },
  } as const;

  /** What nobody can give this sort: "Manage" belongs to people, the organization, and an object at itself. */
  const mayManage = (sort: Sort, mailbox: Mailbox, open: Mailbox) =>
    sort === "object" ? mailbox === open : sort !== "own" && sort !== "other object" && sort !== "code";

  /** The answers of one sort at every level, one row for each level and one cell for each of `SIGN_INS`. */
  const table = async (sort: Sort) => {
    const manager = await addPerson();
    const open = await addMailbox(`Open ${sort}`, SUBJECTS);
    const gone = await addMailbox(`Gone ${sort}`, []);
    await startWith(manager, [open, gone]);
    const callers: [Level, Caller][] = [];
    for (const level of LEVELS) {
      const caller = await addCaller(sort, open);
      // Only with its person's "Manage" can an account with rights of its own get anything.
      if (sort === "own") await startWith(caller.person, [open, gone]);
      await assign(open.conversations[0]!.id, caller);
      if (level !== "none")
        for (const mailbox of [open, gone]) {
          const granted = await grantMailboxAccess({
            // Nobody else can add it.
            context: (sort === "own" ? caller.person : manager).context,
            mailboxId: mailbox.id,
            principal: caller.principal,
            ...GRANTS[level],
          });
          expect(`${sort} ${level} ${granted.ok}`).toBe(`${sort} ${level} ${level !== "manage" || mayManage(sort, mailbox, open)}`);
        }
      callers.push([level, caller]);
    }
    unwrap(await deleteMailbox(manager.context, gone.id));
    const rows: Partial<Record<Level, string[]>> = {};
    for (const [level, caller] of callers) {
      if (level === "manage" && !mayManage(sort, open, open)) continue;
      const reads = level === "none" ? [] : [caller.principal];
      expect(await readableMailboxPrincipals(open.id, [caller.principal])).toEqual(reads);
      rows[level] = [];
      for (const scopes of SIGN_INS) rows[level].push(await answers(caller.signIn(scopes), open, gone));
    }
    return rows;
  };

  const NOTHING = "none: nothing";
  /** One row for each level: a sign-in without limits, `read`, `read write`, and one for something else. */
  const EXPECTED = {
    none: [NOTHING, NOTHING, NOTHING, NOTHING],
    assigned: ["read: mine", "read: mine", "read: mine", NOTHING],
    edit: ["write: mine theirs", "read: mine theirs", "write: mine theirs", NOTHING],
    manage: ["admin: mine theirs, deleted", "read: mine theirs", "write: mine theirs", NOTHING],
  };
  const { manage: _, ...withoutManage } = EXPECTED;
  const whateverTheSignIn = (answer: string) => SIGN_INS.map(() => answer);
  const BY_SORT: Record<Sort, Partial<Record<Level, string[]>>> = {
    // The browser of a person has no scopes.
    person: {
      none: whateverTheSignIn(EXPECTED.none[0]!),
      assigned: whateverTheSignIn(EXPECTED.assigned[0]!),
      edit: whateverTheSignIn(EXPECTED.edit[0]!),
      manage: whateverTheSignIn(EXPECTED.manage[0]!),
    },
    owner: EXPECTED,
    organization: EXPECTED,
    agent: EXPECTED,
    own: withoutManage,
    "other object": withoutManage,
    // It ends with its mailbox and manages no other one, so it never finds a deleted one.
    object: { ...withoutManage, manage: ["admin: mine theirs", ...EXPECTED.manage.slice(1)] },
    // A mandate always names its scopes.
    code: {
      none: EXPECTED.none,
      assigned: [NOTHING, ...EXPECTED.assigned.slice(1)],
      edit: [NOTHING, ...EXPECTED.edit.slice(1)],
    },
  };

  /** Gives this person "Manage", as creating a mailbox does. */
  const startWith = async (manager: { id: string }, mailboxes: readonly Mailbox[]) => {
    for (const mailbox of mailboxes) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
        VALUES (${manager.id}::uuid, 'admin') RETURNING id`;
      await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox.id}::uuid, ${row!.id}::uuid)`;
    }
  };

  for (const sort of SORTS)
    test(`${sort}: list, search, one message, live changes and deleted mailboxes`, async () => {
      expect(await table(sort)).toEqual(BY_SORT[sort]);
    });

  test("the account with which an app itself signs in sees nothing that is not public", async () => {
    const manager = await addPerson();
    const open = await addMailbox("Open app", SUBJECTS);
    const gone = await addMailbox("Gone app", []);
    await startWith(manager, [open, gone]);
    /** Written past `createAccess()`: the question is what an entry gives, not whether it can be made. */
    const addWithEntry = async (sort: "app" | "organization", { permission, scope }: (typeof GRANTS)[keyof typeof GRANTS]) => {
      const caller = await addCaller(sort, open);
      await assign(open.conversations[0]!.id, caller);
      for (const mailbox of [open, gone]) {
        const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
          VALUES (${caller.id}::uuid, ${permission}) RETURNING id`;
        await (scope === "assigned"
          ? sql`INSERT INTO mail.mailbox_assigned_access (mailbox_id, access_id) VALUES (${mailbox.id}::uuid, ${row!.id}::uuid)`
          : sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox.id}::uuid, ${row!.id}::uuid)`);
      }
      return caller;
    };
    const callers: [keyof typeof GRANTS, Caller, Caller][] = [];
    for (const level of ["assigned", "edit", "manage"] as const)
      callers.push([level, await addWithEntry("app", GRANTS[level]), await addWithEntry("organization", GRANTS[level])]);
    unwrap(await deleteMailbox(manager.context, gone.id));

    for (const [level, app, organization] of callers) {
      // The same entries count for an account of the organization.
      expect(await answers(organization.signIn(), open, gone)).toBe(EXPECTED[level][0]!);
      // No event of the mailbox reaches the app, and nobody can assign a conversation to its account.
      expect(await readableMailboxPrincipals(open.id, [app.principal, organization.principal])).toEqual([organization.principal]);
      const eligible = await listEligibleAssignees({ mailboxId: open.id, userIds: [app.id, organization.id] });
      expect(eligible.map((one) => one.id)).toEqual([organization.id]);
      for (const scopes of SIGN_INS) expect(await answers(app.signIn(scopes), open, gone)).toBe(NOTHING);
    }
  });
});
