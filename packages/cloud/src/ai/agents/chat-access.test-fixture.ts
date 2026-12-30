import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { invocationAuthorityFromRequest } from "../../services/identity/invocation-authority";
import { resolveIssuanceAuthority } from "../../services/identity/issue-invocation";
import { loadCurrentUser } from "../../services/session/user";
import { createAiShortId } from "../short-id";

const HOUR = 3_600_000;

type NewChat = { agentId?: string; privateTo?: string; userId?: string; accountId?: string };

/** A chat with exactly these facts, also a state that Cloud never writes. */
export const addChat = async ({ agentId, privateTo, userId, accountId }: NewChat, db: typeof sql = sql): Promise<string> => {
  const [chat] = await db<{ id: string }[]>`
    INSERT INTO ai.conversations (short_id, title, agent_id, private_to, created_by_user_id, created_by_service_account_id)
    VALUES (${createAiShortId()}, 'Example chat', ${agentId ?? null}::uuid, ${privateTo ?? null}::uuid, ${userId ?? null}::uuid,
      ${accountId ?? null}::uuid) RETURNING id`;
  if (!chat) throw new Error("The prepared chat is missing");
  return chat.id;
};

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

/** An account with all rights of its person acts only under a mandate that is active now. */
const mandateOf = async (accountId: string, personId: string): Promise<string> => {
  const [mandate] = await sql<{ id: string }[]>`
    INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
    VALUES ('service_account', ${accountId}::uuid, 'core', 'example', ${crypto.randomUUID()}, '{"version": 1}'::jsonb, ${personId}::uuid)
    RETURNING id`;
  if (!mandate) throw new Error("The prepared mandate is missing");
  return mandate.id;
};

/** An account that works on its own order, such as an agent. `personId`: it uses the rights of this person. */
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
      mandate_id: personId ? await mandateOf(accountId, personId) : crypto.randomUUID(),
      mandate_revision: 1,
      workload_type: "example",
      workload_id: "example",
    },
    "core",
  );
  if (!authority) throw new Error("The account cannot act");
  return authority;
};
