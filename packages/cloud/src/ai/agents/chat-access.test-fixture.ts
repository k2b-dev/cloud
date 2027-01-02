import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { delegateSessionToAccount } from "../../services/identity";
import { invocationAuthorityFromRequest } from "../../services/identity/invocation-authority";
import { resolveIssuanceAuthority } from "../../services/identity/issue-invocation";
import { serviceAccounts } from "../../services/service-accounts";
import { loadCurrentUser } from "../../services/session/user";
import { createAiShortId } from "../short-id";
import { defaultAgentId, mandateOf } from "./agents.test-fixture";

const HOUR = 3_600_000;

/** A thread of this agent, or of the default agent of `userId`. `privateTo` names the person of a private chat. */
type NewChat = { userId: string } | { agentId: string; privateTo?: string };

export const addChat = async (chat: NewChat, db: typeof sql = sql): Promise<string> => {
  const { agentId, privateTo = null } = "userId" in chat ? { agentId: await defaultAgentId(chat.userId, db) } : chat;
  const [row] = await db<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, agent_id, private_to, is_main)
    VALUES (${createAiShortId()}, 'Example chat', ${agentId}::uuid, ${privateTo}::uuid, ${privateTo !== null}) RETURNING id`;
  if (!row) throw new Error("The prepared chat is missing");
  return row.id;
};

/** A chat that the database refuses, such as a private one without its person. */
export const addRefusedChat = ({ agentId, privateTo }: { agentId: string; privateTo?: string }): Promise<string> =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`.simple();
    const [row] = await tx<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, agent_id, private_to)
      VALUES (${createAiShortId()}, 'Example chat', ${agentId}::uuid, ${privateTo ?? null}::uuid) RETURNING id`;
    if (!row) throw new Error("The prepared chat is missing");
    return row.id;
  });

/** A browser session as the sign-in leaves it on the request. */
export const inBrowser = async (userId: string): Promise<RequestAuthority> => {
  const user = await loadCurrentUser({ userId });
  if (!user) throw new Error("The prepared person is missing");
  return {
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId },
    credentialKind: "session",
    credentialProof: {
      kind: "session",
      userId,
      sid: crypto.randomUUID(),
      authEpoch: 0,
      expiresAt: new Date(Date.now() + HOUR).toISOString(),
    },
    scopes: [],
  };
};

/** The same request after another application has passed it on. */
export const passedOn = async (request: RequestAuthority): Promise<RequestAuthority> => {
  const authority = await resolveIssuanceAuthority(invocationAuthorityFromRequest(request), "mail");
  if (!authority) throw new Error("The call was not passed on");
  return authority;
};

/** An account that is no agent acts with all rights of its person only under a mandate that is active now. This writes one. */
const exampleMandate = async (accountId: string, personId: string) => {
  const [mandate] = await sql<{ mandate_id: string; mandate_revision: number; workload_type: string; workload_id: string }[]>`
    INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
    VALUES ('service_account', ${accountId}::uuid, 'core', 'example', ${crypto.randomUUID()}, '{"version": 1}'::jsonb, ${personId}::uuid)
    RETURNING id AS mandate_id, revision::int AS mandate_revision, workload_type, workload_id`;
  if (!mandate) throw new Error("The prepared mandate is missing");
  return { ...mandate };
};
/** Without the rights of a person nothing looks for the mandate. */
const noMandate = () => ({ mandate_id: crypto.randomUUID(), mandate_revision: 1, workload_type: "example", workload_id: "example" });

/** An account that works on its own order: an agent under its mandate, or any other account. `personId`: it uses the rights of this person. */
export const asAccount = async (accountId: string, personId?: string): Promise<RequestAuthority> => {
  const authority = await resolveIssuanceAuthority(
    {
      sub: accountId,
      principal_type: "service_account",
      access_subject_type: personId ? "user" : "service_account",
      access_subject_id: personId ?? accountId,
      ...(personId ? { delegated_user_id: personId } : {}),
      credential_kind: "mandate",
      scopes: [],
      ...((await mandateOf(accountId)) ?? (personId ? await exampleMandate(accountId, personId) : noMandate())),
    },
    "core",
  );
  if (!authority) throw new Error("The account cannot act");
  return authority;
};

/**
 * Every way in which something acts with the rights of a person: whether it is the person themselves, and which sign-in of
 * Cloud it shows. Without `signIn` something stands between the sign-in and the chat.
 */
export const WAYS = {
  browser: { inPerson: true, signIn: "session" },
  phone: { inPerson: true, signIn: "mobile" },
  "OAuth program": { inPerson: false, signIn: "oauth" },
  "API key": { inPerson: false, signIn: "api_key" },
  "own agent": { inPerson: false },
  "own account beside a session": { inPerson: false },
  "passed on by an app": { inPerson: false },
  "work that Cloud calls a session": { inPerson: false },
} as const satisfies Record<string, { inPerson: boolean; signIn?: string }>;
export type Way = keyof typeof WAYS;

/** The request of this person in each of these ways. `agentAccountId` is the account of their own agent. */
export const inEveryWay = async (userId: string, agentAccountId: string): Promise<Record<Way, RequestAuthority>> => {
  const browser = await inBrowser(userId);
  if (browser.actor.kind !== "user") throw new Error("A person signs in as a person");
  const byAgent = await asAccount(agentAccountId, userId);
  const key = await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: userId });
  if (!key.ok || byAgent.actor.kind !== "service_account" || !byAgent.actor.delegatedUser) throw new Error("The account is missing");
  return {
    browser,
    phone: { ...browser, actor: { ...browser.actor, sessionKind: "app" } },
    "OAuth program": {
      ...browser,
      actor: { ...browser.actor, oauthScopes: ["read", "write"] },
      credentialKind: "oauth",
      credentialProof: { kind: "oauth", payload: { client_id: "cloud-cli" } },
      scopes: ["read", "write"],
    },
    "API key": {
      actor: {
        kind: "service_account",
        serviceAccount: key.data,
        delegatedUser: byAgent.actor.delegatedUser,
        scopes: [],
        unscoped: true,
      },
      accessSubject: { type: "user", userId },
      credentialKind: "api_key",
      credentialProof: { kind: "api_key", credentialId: crypto.randomUUID() },
      scopes: [],
    },
    "own agent": byAgent,
    // A session and an account at once: the kind of sign-in alone would say that the person sits there.
    "own account beside a session": delegateSessionToAccount(browser, key.data),
    "passed on by an app": await passedOn(browser),
    "work that Cloud calls a session": {
      actor: browser.actor,
      accessSubject: browser.accessSubject,
      credentialKind: "session",
      scopes: [],
    },
  };
};
