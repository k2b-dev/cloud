import type { AppMeta } from "../../contracts/app";
import type { RequestAuthority } from "../../server/middleware/auth";
import { canUseApp } from "../app-access";
import { loadCurrentUser } from "../session/user";
import { resolveResourceReaders } from "./resource-readers";

/**
 * The authority to read as one person, decided now, for a route that opens without a sign-in through an address of that
 * person, such as a calendar subscription. `null` when the account does not exist, is locked, has expired or belongs to
 * a kind of account that is switched off, and when the application is not open to it. What the person may read inside
 * the application stays the application's own check. The authority carries the scope `read` alone, so it changes nothing.
 */
export const readAuthorityOfPerson = async (
  userId: string,
  app: Pick<AppMeta, "id" | "access">,
  options: { signal?: AbortSignal } = {},
): Promise<RequestAuthority | null> => {
  const [reader] = await resolveResourceReaders([{ type: "user", userId }]);
  if (!reader) return null;
  const user = await loadCurrentUser({ userId });
  if (!user) return null;
  const authority: RequestAuthority = {
    actor: { kind: "user", user, oauthScopes: ["read"] },
    accessSubject: reader.subject,
    credentialKind: "oauth",
    scopes: ["read"],
  };
  return (await canUseApp(authority, app, options)) ? authority : null;
};
