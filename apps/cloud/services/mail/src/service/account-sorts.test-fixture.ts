import { sql } from "@k2b/cloud";
import type { ResourcePrincipal } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { type ServiceAccount, serviceAccounts } from "@k2b/cloud/services";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { unwrap } from "@k2b/stdlib";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { seedSummary } from "./summary-fixture";

/** Everybody who can sign in: a person, and one account of each sort. */
export const SORTS = ["person", "owner", "own", "object", "other object", "organization", "agent", "code"] as const;
export type Sort = (typeof SORTS)[number];
/** Also the account with which an app itself signs in. No entry of access counts for it. */
type CallerSort = Sort | "app";

/** The scopes of the sign-in; `null` is an API key without scopes, and for a person their browser. */
export type Scopes = readonly string[] | null;

export type Caller = {
  /** Who the entries of access and the assignments name. */
  principal: Extract<ResourcePrincipal, { type: "user" | "service_account" }>;
  id: string;
  /** The person behind it, also of an account with rights of its own. */
  person: Person;
  account: ServiceAccount | null;
  signIn: (scopes?: Scopes) => MailRequestContext;
};
export type Person = { id: string; context: MailRequestContext };

/** People, accounts and mailboxes for tests of who sees what. Only made-up data; `cleanUp()` removes all of it. */
export const accountSorts = (prefix: string) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const users: string[] = [];
  const accounts: string[] = [];
  const mailboxes: string[] = [];
  let count = 0;

  const addPerson = async (options: { admin?: boolean } = {}): Promise<Person> => {
    const uid = `${prefix}-${suffix}-${++count}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', 'Anna Example', ${options.admin ?? false}) RETURNING id`;
    users.push(row!.id);
    const user = buildProjectedUser({
      id: row!.id,
      uid,
      provider: "local",
      profile: "user",
      display_name: "Anna Example",
      effective_admin: options.admin ?? false,
    });
    return { id: user.id, context: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } } };
  };

  const addAccount = async (
    sort: Exclude<CallerSort, "person">,
    personId: string,
    mailbox: { shortId: string },
  ): Promise<ServiceAccount> => {
    const name = `${sort} ${suffix} ${++count}`;
    const id = await (async () => {
      if (sort === "code") return (await insertCodeAccount(`mail.mailbox:${mailbox.shortId}`)).id;
      if (sort === "owner") return unwrap(await serviceAccounts.createUserDelegated({ name, delegatedUserId: personId })).id;
      if (sort === "organization" || sort === "agent") {
        const { id } = unwrap(await serviceAccounts.createStandalone({ name }));
        // Older accounts of the organization are still stored as `standalone`.
        if (sort === "organization") await sql`UPDATE auth.service_accounts SET kind = 'standalone' WHERE id = ${id}::uuid`;
        return id;
      }
      if (sort === "own") {
        // Only Core offers a function for it, because the person confirms it there.
        const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, owned_by_user_id, account_access)
          VALUES (${name}, NULL, ${personId}::uuid, 'own') RETURNING id`;
        return row!.id;
      }
      const resource = {
        object: { appId: "mail", resourceType: "mailbox", resourceId: mailbox.shortId },
        "other object": { appId: "demo", resourceType: "item", resourceId: crypto.randomUUID() },
        app: { appId: "demo", resourceType: "cloud.app", resourceId: "demo" },
      }[sort];
      return unwrap(await serviceAccounts.createResourceBound({ name, ...resource })).id;
    })();
    accounts.push(id);
    const account = await serviceAccounts.get({ id });
    if (!account) throw new Error("Missing account");
    return account;
  };

  /** What Cloud hands on for the sign-in of this account. Code acts only through the mandate of its version. */
  const contextOf = (sort: CallerSort, account: ServiceAccount, person: Person, scopes: Scopes): MailRequestContext => {
    const actor = { kind: "service_account" as const, serviceAccount: account, scopes: [...(scopes ?? [])] };
    const key = { credentialId: crypto.randomUUID(), ...(scopes === null ? { unscoped: true as const } : {}) };
    if (sort === "owner") {
      const { user } = person.context.actor as Extract<RequestAuthority["actor"], { kind: "user" }>;
      return {
        actor: { ...actor, ...key, delegatedUser: user },
        accessSubject: { type: "user", userId: person.id, delegatedByServiceAccountId: account.id },
      };
    }
    const accessSubject = { type: "service_account" as const, serviceAccountId: account.id };
    if (sort !== "code") return { actor: { ...actor, ...key, delegatedUser: null }, accessSubject };
    return {
      actor: {
        ...actor,
        delegatedUser: null,
        delegation: {
          kind: "invocation",
          callingAppId: "core",
          credentialKind: "mandate",
          invocationId: "call",
          mandateId: "33333333-3333-4333-8333-333333333333",
          mandateRevision: 1,
          workloadType: "code.version",
          workloadId: "version",
        },
      },
      accessSubject,
    };
  };

  /** A new caller of this sort. The account of an object belongs to `mailbox`, that of another object to one of a different app. */
  const addCaller = async (
    sort: CallerSort,
    mailbox: { shortId: string },
    options: { admin?: boolean; person?: Person } = {},
  ): Promise<Caller> => {
    const person = options.person ?? (await addPerson(options));
    if (sort === "person")
      return { principal: { type: "user", userId: person.id }, id: person.id, person, account: null, signIn: () => person.context };
    const account = await addAccount(sort, person.id, mailbox);
    const principal: Caller["principal"] =
      sort === "owner" ? { type: "user", userId: person.id } : { type: "service_account", serviceAccountId: account.id };
    return {
      principal,
      id: sort === "owner" ? person.id : account.id,
      person,
      account,
      signIn: (scopes = null) => contextOf(sort, account, person, scopes),
    };
  };

  /** A mailbox with one message in each of the named conversations, all in the inbox. Nobody has access yet. */
  const addMailbox = async (name: string, subjects: readonly string[]) => {
    const shortId = newShortId();
    const [mailbox] = await sql<{ id: string }[]>`INSERT INTO mail.mailboxes (short_id, name) VALUES (${shortId}, ${name}) RETURNING id`;
    const id = mailbox!.id;
    mailboxes.push(id);
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${id}::uuid, '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}, 'active') RETURNING id`;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'Inbox', 'Inbox', 'inbox', 'current') RETURNING id`;
    const conversations: { id: string; shortId: string; messageId: string; messageShortId: string; subject: string }[] = [];
    for (const [position, subject] of subjects.entries()) {
      const conversationShortId = newShortId();
      const messageShortId = newShortId();
      const [conversation] = await sql<{ id: string }[]>`
        INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_message_at)
        VALUES (${conversationShortId}, ${id}::uuid, ${subject}, 'Customer', now() - make_interval(mins => ${position})) RETURNING id`;
      await seedSummary(sql, id, conversation!.id, subject);
      const [message] = await sql<{ id: string }[]>`
        INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes,
          content_hash, hydration_status, plain_text)
        VALUES (${messageShortId}, ${id}::uuid, ${`<${messageShortId}@example.test>`}, ${subject}, ${subject.toLowerCase()},
          now() - make_interval(mins => ${position}), 10, ${new Bun.CryptoHasher("sha256").update(messageShortId).digest("hex")}, 'complete', ${`${subject} body`}) RETURNING id`;
      await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
        VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0)`;
      await sql`INSERT INTO mail.message_addresses (message_id, role, position, email, normalized_email)
        VALUES (${message!.id}::uuid, 'from', 0, 'customer@example.test', 'customer@example.test')`;
      const [ref] = await sql<{ id: string }[]>`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        VALUES (${folder!.id}::uuid, ${message!.id}::uuid, 1, ${position + 1}) RETURNING id`;
      await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags)
        VALUES (${ref!.id}::uuid, ${folder!.id}::uuid, ${message!.id}::uuid, ARRAY[]::text[])`;
      await sql`INSERT INTO mail.message_search_chunks (message_id, mailbox_id, position, search_document)
        VALUES (${message!.id}::uuid, ${id}::uuid, 0, to_tsvector('simple', ${`${subject} body`}))`;
      conversations.push({
        id: conversation!.id,
        shortId: conversationShortId,
        messageId: message!.id,
        messageShortId,
        subject,
      });
    }
    return { id, shortId, name, conversations };
  };

  const assign = (conversationId: string, caller: Pick<Caller, "principal">) =>
    caller.principal.type === "user"
      ? sql`INSERT INTO mail.conversation_assignees (conversation_id, user_id) VALUES (${conversationId}::uuid, ${caller.principal.userId}::uuid)`
      : sql`INSERT INTO mail.conversation_assignees (conversation_id, service_account_id)
          VALUES (${conversationId}::uuid, ${caller.principal.serviceAccountId}::uuid)`;

  const cleanUp = async () => {
    for (const id of mailboxes) {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${id}::uuid
        UNION ALL SELECT access_id FROM mail.mailbox_assigned_access WHERE mailbox_id = ${id}::uuid)`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${id}::uuid`;
    }
    for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  };

  return { addPerson, addCaller, addMailbox, assign, cleanUp };
};
