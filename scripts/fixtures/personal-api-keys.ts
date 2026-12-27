import { accounts } from "../../packages/cloud/src/services/accounts";
import { serviceAccountCredentials } from "../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../packages/cloud/src/services/service-accounts";
import { session } from "../../packages/cloud/src/services/session";

/**
 * One key from the production personal-key issuer, which has no scopes and an account of its own, and
 * two limited keys from before that share the account `accountId`.
 */
export const personalApiKeys = async (userId: string, sessionToken: string) => {
  const user = await accounts.users.get({ id: userId });
  const authenticated = await session.authenticate(sessionToken);
  if (!user || !authenticated) throw new Error("Missing confirmed fixture sign-in");
  const full = await serviceAccountCredentials.createUserApiToken({
    user,
    browserSignIn: { userId, sid: authenticated.data.sid },
    name: "Full access control",
  });
  if (!full.ok) throw new Error(full.error.message);
  if (full.data.credential.scopes !== null) throw new Error("A full personal key has no scopes");
  const shared = await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: userId });
  if (!shared.ok) throw new Error(shared.error.message);
  const accountId = shared.data.id;
  const limited = async (scope: "read" | "write") => {
    const key = await serviceAccountCredentials.createApiToken({
      serviceAccountId: accountId,
      name: `${scope === "read" ? "Read" : "Write"} control`,
      scopes: [scope],
    });
    if (!key.ok) throw new Error(key.error.message);
    return key.data.token;
  };
  const [read, write] = [await limited("read"), await limited("write")];
  return {
    accountId,
    full: { authorization: `Bearer ${full.data.token}` },
    read: { authorization: `Bearer ${read}` },
    write: { authorization: `Bearer ${write}` },
  };
};

/** The limit of a key as sign-in puts it on the actor. A key without scopes has an empty list and says so. */
export const signedInLimit = ({ scopes }: { scopes: string[] | null }) => ({
  scopes: scopes ?? [],
  ...(scopes === null ? { unscoped: true as const } : {}),
});
