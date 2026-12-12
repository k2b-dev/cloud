import { accounts } from "../../packages/cloud/src/services/accounts";
import { serviceAccountCredentials } from "../../packages/cloud/src/services/service-account-credentials";
import { session } from "../../packages/cloud/src/services/session";

/** Use the production personal-key issuer, including its empty-scope full-access contract. */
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
  const read = await serviceAccountCredentials.createApiToken({
    serviceAccountId: full.data.credential.serviceAccountId,
    name: "Read control",
    scopes: ["read"],
  });
  const write = await serviceAccountCredentials.createApiToken({
    serviceAccountId: full.data.credential.serviceAccountId,
    name: "Write control",
    scopes: ["write"],
  });
  if (!read.ok) throw new Error(read.error.message);
  if (!write.ok) throw new Error(write.error.message);
  if (full.data.credential.scopes.length) throw new Error("Full personal key must retain its stored scope contract");
  return {
    accountId: full.data.credential.serviceAccountId,
    full: { authorization: `Bearer ${full.data.token}` },
    read: { authorization: `Bearer ${read.data.token}` },
    write: { authorization: `Bearer ${write.data.token}` },
  };
};
