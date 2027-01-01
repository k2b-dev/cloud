import {
  type CapabilityExecutionContext,
  type CloudResourceView,
  PERSON_SERVICE_ACCOUNTS_PAGE,
  type ServiceAccountKind,
  type UniversalSearchInput,
} from "@k2b/cloud/contracts";
import { requestCaller } from "@k2b/cloud/server";
import type { accountsAppService } from "@k2b/cloud/services";
import { err, fail, ok } from "@k2b/stdlib";

import { accountsSearchMessages } from "./search-messages";

type FoundServiceAccount = { id: string; kind: ServiceAccountKind | null };

/**
 * Where a found service account opens. An administrator finds only their own accounts among those of people, and these
 * have no stored kind and no record in the administration: they are on the person's own page. Every other account that this
 * search finds has a record. An account of Code has none, and the directory never returns one here. The directory does not
 * say who owns an account, so the missing kind is what tells an own account apart.
 */
export const serviceAccountHref = (account: FoundServiceAccount): string =>
  account.kind === null ? PERSON_SERVICE_ACCOUNTS_PAGE : `/app/accounts/users/${encodeURIComponent(account.id)}`;

export const searchAccounts = async (
  input: UniversalSearchInput,
  context: Pick<CapabilityExecutionContext, "authority" | "locale">,
  list: typeof accountsAppService.entity.list,
) => {
  const t = accountsSearchMessages.resolve([context.locale]).t;
  const user = context.authority && requestCaller(context.authority).person;
  // A service account with rights of its own finds nothing here, and hears so before anything is looked up.
  if (!user) return fail({ code: "ONLY_FOR_PEOPLE" as const, message: t.needsPerson, status: 400 as const });
  if (!user.roles.includes("user")) return fail(err.forbidden(t.unavailable));
  if (input.scope) return fail(err.badInput("Unsupported account search context"));
  const page = await list({
    actor: { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider },
    search: input.query,
    kinds: user.roles.includes("admin") ? ["user", "group", "service_account"] : ["group"],
    signInAccountsOfApps: true,
    pagination: { page: 1, perPage: input.limit },
  });
  const data: CloudResourceView[] = page.items.map((item) => {
    if (item.kind === "user")
      return {
        ref: { type: "accounts.user", id: item.user.id },
        title: (item.user.displayName || item.user.mail || item.user.uid).slice(0, 500),
        preview: [item.user.uid, item.user.mail].filter(Boolean).join(" · ").slice(0, 2000),
        icon: "ti ti-user",
        priority: 4,
        links: [{ rel: "open", href: `/app/accounts/users/${encodeURIComponent(item.user.id)}` }],
      };
    if (item.kind === "group")
      return {
        ref: { type: "accounts.group", id: item.group.id },
        title: item.group.name.slice(0, 500),
        preview: (item.group.description || "").slice(0, 2000),
        icon: "ti ti-users-group",
        priority: 4,
        links: [{ rel: "open", href: `/app/accounts/groups/${encodeURIComponent(item.group.id)}` }],
      };
    return {
      ref: { type: "accounts.service-account", id: item.serviceAccount.id },
      title: item.serviceAccount.name.slice(0, 500),
      preview: item.serviceAccount.status,
      icon: "ti ti-user-key",
      priority: 4,
      links: [{ rel: "open", href: serviceAccountHref(item.serviceAccount) }],
    };
  });
  return ok({ data });
};
