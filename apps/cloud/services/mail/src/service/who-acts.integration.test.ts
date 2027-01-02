import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type Result, unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import { grantMailboxAccess, grantMailboxAccessAsPlatformAdmin } from "./access";
import { accountSorts, type Caller, SORTS } from "./account-sorts.test-fixture";
import type { MailRequestContext } from "./auth";
import { exportMailAutomation } from "./automation-export";
import { keepConversation } from "./conversation-keeps";
import { requireConsolidationReader } from "./drafts";
import { exportKeptConversations } from "./kept-conversations";
import { listProviderConnections } from "./provider-connections";
import { createSavedConversationView } from "./saved-views";

/** Everybody who can call Mail. The phone is the same person in the Cloud app, where nobody administers Cloud. */
const CALLERS = [...SORTS, "app", "phone"] as const;

suiteFor(
  "database",
  "nats",
  "valkey",
)("who acts in Mail", () => {
  const { addPerson, addCaller, addMailbox, cleanUp } = accountSorts("mail-who-acts");

  beforeAll(migrate);
  afterAll(cleanUp);

  const answer = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code);
  const PROVIDER_LIMIT = "Provider connection changes require admin scope";

  /** The person behind every caller administers Cloud and manages the mailbox, so a refusal is only about who acts. */
  const answers = async (sort: (typeof CALLERS)[number]) => {
    const mailbox = await addMailbox(`Acts ${sort}`, ["kept"]);
    const caller: Caller = await addCaller(sort === "phone" ? "person" : sort, mailbox, { admin: true });
    const { context: browser } = caller.person;
    const [manages] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${caller.person.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox.id}::uuid, ${manages!.id}::uuid)`;
    const conversation = { mailboxId: mailbox.id, conversationId: mailbox.conversations[0]!.id };
    unwrap(await keepConversation({ ...conversation, context: browser }));
    if (caller.principal.type === "service_account" && sort !== "app") {
      const permission = sort === "object" || sort === "organization" || sort === "agent" ? "admin" : "write";
      unwrap(await grantMailboxAccess({ context: browser, mailboxId: mailbox.id, principal: caller.principal, permission }));
    }

    const signIn = (scopes: readonly string[] | null): MailRequestContext => {
      const context = caller.signIn(scopes);
      if (sort !== "phone" || context.actor.kind !== "user") return context;
      const user = { ...context.actor.user, roles: context.actor.user.roles.filter((role) => role !== "admin") };
      return { ...context, actor: { kind: "user", user, sessionKind: "app" } };
    };
    // The key of a person's own account never has scopes, and Code acts with "read" and "write", however much it is allowed.
    const only = { own: null, code: ["read", "write"] };
    const sorted = (scopes: readonly string[]) => signIn(sort === "own" || sort === "code" ? only[sort] : scopes);
    const limited = sorted(["read", "write"]);
    const manager = sorted(["admin"]);

    const connections = async (context: MailRequestContext) => {
      const result = await listProviderConnections(context, mailbox.id);
      return !result.ok && result.error.message === PROVIDER_LIMIT ? "sign-in too small" : answer(result);
    };
    const colleague = await addPerson();
    const shared = await grantMailboxAccessAsPlatformAdmin({
      context: manager,
      mailboxId: mailbox.id,
      principal: { type: "user", userId: colleague.id },
      permission: "read",
    });
    const view = await createSavedConversationView({
      context: limited,
      mailboxId: mailbox.id,
      input: { scope: "mailbox", name: "Open", filter: { expression: { type: "all" }, sort: "newest" } },
    });
    // The view and its entry in the activity name the same one.
    const [saved] = view.ok
      ? await sql<{ kind: string; id: string }[]>`SELECT actor_kind AS kind, actor_id AS id FROM mail.activity_events
          JOIN mail.saved_conversation_views saved ON saved.id = target_id AND (saved.created_by_kind, saved.created_by_id) = (actor_kind, actor_id)
          WHERE target_type = 'saved_conversation_view' AND target_id = ${view.data.id}::uuid`
      : [];
    const kept = await exportKeptConversations(manager, [conversation]);
    const label: string | null = kept.ok ? (await new Response(kept.data).json()).exportedBy.label : null;
    return {
      notice: answer(requireConsolidationReader(limited)),
      connections: [await connections(limited), await connections(manager)],
      allRules: answer(await exportMailAutomation(manager, {})),
      repairsAccess: answer(shared),
      savedBy: saved ? [saved.kind, saved.id === (caller.account?.id ?? caller.id) ? "itself" : "somebody else"] : answer(view),
      exportedBy: (caller.account ? label?.replace(caller.account.name, "its account") : label) ?? answer(kept),
    };
  };

  const person = {
    notice: "ok",
    connections: ["ok", "ok"],
    allRules: "ok",
    repairsAccess: "ok",
    savedBy: ["user", "itself"],
    exportedBy: "Anna Example",
  };
  const program = {
    notice: "ONLY_FOR_PEOPLE",
    connections: ["sign-in too small", "ok"],
    allRules: "FORBIDDEN",
    repairsAccess: "FORBIDDEN",
    savedBy: ["service_account", "itself"],
    exportedBy: "FORBIDDEN",
  };
  const editor = { ...program, connections: ["sign-in too small", "FORBIDDEN"] };
  const without = (answer: string) => ({ ...program, connections: [answer, answer] });
  const expected: Record<(typeof CALLERS)[number], typeof person | (Omit<typeof program, "savedBy"> & { savedBy: string | string[] })> = {
    person,
    phone: { ...person, allRules: "FORBIDDEN", repairsAccess: "FORBIDDEN", exportedBy: "FORBIDDEN" },
    // With the rights of the person, but still not the person.
    owner: { ...program, repairsAccess: "ok", exportedBy: "Anna Example via its account" },
    // Nothing of the person, although this person administers Cloud.
    own: without("FORBIDDEN"),
    object: program,
    "other object": editor,
    organization: program,
    agent: program,
    code: without("sign-in too small"),
    app: { ...editor, savedBy: "FORBIDDEN" },
  };

  test.each([...CALLERS])("%s", async (sort) => {
    expect(await answers(sort)).toEqual(expected[sort]);
  });
});
