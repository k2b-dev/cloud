import type { SQL } from "bun";
import { actsForPersonId } from "../access/service-account-facts";
import type { User } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { RequestActor, ServiceAccountRequestActor } from "../server";
import { isAccountAllowed } from "../services/account-category-policy";
import { isAccountExpired } from "../services/account-model";
import { accounts } from "../services/accounts";
import { serviceAccounts } from "../services/service-accounts";
import { withoutAdminRole } from "../services/session/user";
import type { AiSenderRefusal } from "./queue-contracts";
import { AiTurnFailure } from "./turn-failure";

/** The sender of a stored message may not go on. Nobody else's rights take their place, also not those of the chat's owner. */
export class AiSenderRefused extends AiTurnFailure {
  constructor(readonly refusal: AiSenderRefusal) {
    super("sender_refused", "The sender of this message may no longer use this chat.");
  }
}

type UserSender = Extract<RequestActor, { kind: "user" }>;

/**
 * A sender with the limit of its sign-in as Cloud writes it now. Before each key had an account of its own, an empty list
 * of a person's key meant every right, and the stored account did not say whose rights it uses. Now `unscoped` says it.
 */
export const withStoredLimit = <Sender extends RequestActor | undefined>(stored: Sender): Sender =>
  stored?.kind === "service_account" &&
  stored.serviceAccount.access === undefined &&
  stored.delegatedUser &&
  stored.credentialId &&
  stored.scopes.length === 0
    ? { ...stored, unscoped: true as const }
    : stored;

/** The person as they are now, but never as an administrator if the message was not sent as one. */
const currentPerson = async (stored: Pick<User, "id" | "roles">, db: SQL): Promise<User> => {
  const user = await accounts.users.get({ id: stored.id }, { db });
  if (!user || isAccountExpired(user.accountExpires) || !(await isAccountAllowed(user, db))) throw new AiSenderRefused("sender_blocked");
  return stored.roles.includes("admin") ? user : withoutAdminRole(user);
};

/**
 * The key decides whether a program goes on, not the account that the message names: since each key has an account of its
 * own, a key can have moved away from that account.
 */
const currentSignIn = async (stored: ServiceAccountRequestActor, db: SQL): Promise<{ accountId: string; scopes: string[] | null }> => {
  if (!stored.credentialId) return { accountId: stored.serviceAccount.id, scopes: null };
  const [key] = await db<
    { service_account_id: string; scopes: string[] | null }[]
  >`SELECT service_account_id, scopes FROM auth.service_account_credentials
    WHERE id = ${stored.credentialId}::uuid AND status = 'active' AND (expires_at IS NULL OR expires_at > now())`;
  if (!key) throw new AiSenderRefused("sender_key_ended");
  return { accountId: key.service_account_id, scopes: key.scopes };
};

const currentProgram = async (sent: ServiceAccountRequestActor, db: SQL): Promise<ServiceAccountRequestActor> => {
  const stored = withStoredLimit(sent);
  const person = stored.delegatedUser;
  const signIn = await currentSignIn(stored, db);
  const account = await serviceAccounts.getActive({ id: signIn.accountId }, db);
  if (!person || !account || actsForPersonId(account) !== person.id) throw new AiSenderRefused("sender_account_ended");
  const { unscoped, ...sender } = stored;
  const limit = signIn.scopes;
  return {
    ...sender,
    // Of the limit when it was sent and the one the key has now, the lower counts.
    ...(unscoped && !limit ? { unscoped } : {}),
    scopes: !limit ? stored.scopes : unscoped ? limit : stored.scopes.filter((scope) => limit.includes(scope)),
    serviceAccount: { ...account, id: stored.serviceAccount.id },
    delegatedUser: await currentPerson(person, db),
  };
};

/**
 * Who a stored message or answer runs as now. It keeps the limits of the sign-in that sent it, such as its scopes and the
 * mobile app, and loads everything else fresh, so it reads a sender in the form of an older release as well. The end of
 * that browser session or access token is no reason to refuse.
 */
export const currentAiSender = async <Sender extends RequestActor>(
  stored: Sender,
  ownerUserId: string | null,
  db: SQL = sql,
): Promise<Sender extends UserSender ? UserSender : RequestActor> => {
  const current: RequestActor =
    stored.kind === "user" ? { ...stored, user: await currentPerson(stored.user, db) } : await currentProgram(stored, db);
  const person = current.kind === "user" ? current.user : current.delegatedUser;
  if (!person || person.id !== ownerUserId) throw new AiSenderRefused("sender_account_ended");
  return current as Sender extends UserSender ? UserSender : RequestActor;
};
