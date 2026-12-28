import { AI_INFERENCE_SCOPE } from "../../contracts/shared";
import type { AccessSubject } from "../../server/services/access";
import { isAccountExpired } from "../account-model";
import { serviceAccountCredentials } from "../service-account-credentials";

export const authenticateModelsOnlyCredential = async (
  token: string | null | undefined,
): Promise<{ subject: AccessSubject; credentialId: string } | null> => {
  if (!token || !serviceAccountCredentials.isApiToken(token)) return null;
  const authenticated = await serviceAccountCredentials.authenticateApiToken(token);
  if (!authenticated) return null;
  const { credential, serviceAccount, delegatedUser } = authenticated;
  if (
    credential.kind !== "api_token" ||
    credential.status !== "active" ||
    credential.serviceAccountId !== serviceAccount.id ||
    serviceAccount.status !== "active" ||
    credential.scopes?.length !== 1 ||
    credential.scopes[0] !== AI_INFERENCE_SCOPE
  )
    return null;
  if (serviceAccount.kind === "standalone" || serviceAccount.kind === "agent") {
    return { subject: { type: "service_account", serviceAccountId: serviceAccount.id }, credentialId: credential.id };
  }
  const { owner, access } = serviceAccount;
  if (
    access !== "owner" ||
    owner?.kind !== "person" ||
    owner.userId !== delegatedUser?.id ||
    isAccountExpired(delegatedUser.accountExpires)
  )
    return null;
  return { subject: { type: "user", userId: delegatedUser.id }, credentialId: credential.id };
};
