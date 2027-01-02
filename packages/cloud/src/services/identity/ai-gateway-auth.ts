import { isOrganizationAccount, isOwnAccountOfPerson, usesOwnerRights } from "../../access/service-account-facts";
import { aiGatewayAdmits } from "../../ai/gateway";
import type { AccessSubject } from "../../server/services/access";
import { isAccountExpired } from "../account-model";
import { type AuthenticatedServiceAccountCredential, serviceAccountCredentials } from "../service-account-credentials";

/** What the OpenAI-compatible API knows about a key. It never becomes the identity of a request to the rest of Cloud. */
export type AiGatewayCaller = {
  /** Whose models the key may use, and on whose limit its requests count. */
  subject: AccessSubject;
  /** The service account that asks. */
  serviceAccountId: string;
  credentialId: string;
};

const subjectOf = async ({ serviceAccount, delegatedUser }: AuthenticatedServiceAccountCredential): Promise<AccessSubject | null> => {
  if (isOrganizationAccount(serviceAccount)) return { type: "service_account", serviceAccountId: serviceAccount.id };
  // Only an account that a person created by hand, not one that Cloud or an app keeps for them.
  if (serviceAccount.owner?.kind !== "person" || serviceAccount.managedBy) return null;
  const { userId } = serviceAccount.owner;
  if (usesOwnerRights(serviceAccount))
    return delegatedUser?.id === userId && !isAccountExpired(delegatedUser.accountExpires) ? { type: "user", userId } : null;
  return isOwnAccountOfPerson(serviceAccount) && (await aiGatewayAdmits(userId, serviceAccount.id)) ? { type: "user", userId } : null;
};

/**
 * The one place that decides who may use the OpenAI-compatible API: the key of an account with all rights of a person, of
 * an account with rights of its own that the person added to their AI gateway, and of an account of the organization. The
 * first two use the models and the limit of the person. A key with scopes is one from before the changeover. It never works
 * here, also not one that was only for AI models.
 */
export const authenticateAiGateway = async (token: string | null | undefined): Promise<AiGatewayCaller | null> => {
  if (!token || !serviceAccountCredentials.isApiToken(token)) return null;
  const authenticated = await serviceAccountCredentials.authenticateApiToken(token);
  if (!authenticated) return null;
  const { credential, serviceAccount } = authenticated;
  if (
    credential.kind !== "api_token" ||
    credential.status !== "active" ||
    credential.scopes !== null ||
    credential.serviceAccountId !== serviceAccount.id ||
    serviceAccount.status !== "active"
  )
    return null;
  const subject = await subjectOf(authenticated);
  return subject && { subject, serviceAccountId: serviceAccount.id, credentialId: credential.id };
};
