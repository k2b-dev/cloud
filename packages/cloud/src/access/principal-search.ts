import type { CloudResourceRef } from "../contracts/capabilities";
import {
  CODE_ACCOUNT_HANDLE_PATTERN,
  type Principal,
  type ServiceAccountAccess,
  type ServiceAccountOwnerWord,
  type ServiceAccountStatus,
} from "../contracts/shared";
import type { DraftDisplay } from "./access-draft";
import { accessMessages } from "./messages";
import { findOwnAccounts, type OwnAccount } from "./own-accounts";
import type { FoundServiceAccount, PrincipalPickerServiceAccount } from "./PrincipalPicker";
import { principalLabel } from "./principal-label";
import { serviceAccountKindDisplay } from "./service-account-kind";
import { findTargetServiceAccount } from "./service-account-lookup";

type Entity =
  | { kind: "user"; user: { id: string; displayName: string; uid: string; mail: string | null; avatarHash?: string | null } }
  | { kind: "group"; group: { id: string; name: string; label?: string; description: string | null } }
  | { kind: "service_account"; serviceAccount: PrincipalPickerServiceAccount };

/** One principal a search found, with what its row shows. */
export type PrincipalSearchEntry = {
  principal: Principal;
  label: string;
  groupLabel?: string;
  /** A v1 icon class, such as `ti ti-user`. */
  icon: string;
  description?: string;
  avatarHash?: string | null;
  serviceAccountOwner?: ServiceAccountOwnerWord;
  serviceAccountAccess?: ServiceAccountAccess;
  /** What the server says about a service account, such as "Agent". */
  serviceAccountDescription?: string;
  serviceAccountManagedByApp?: true;
  badge?: string;
  /** A service account of the signed-in person, with only the access it is given. */
  own?: true;
};

/** What a list keeps of a principal that somebody picked. */
export const pickedDisplay = (entry: PrincipalSearchEntry): DraftDisplay => ({
  displayName: entry.label,
  groupLabel: entry.groupLabel,
  avatarHash: entry.avatarHash,
  serviceAccountOwner: entry.serviceAccountOwner,
  serviceAccountAccess: entry.serviceAccountAccess,
  ...(entry.serviceAccountDescription ? { serviceAccountDescription: entry.serviceAccountDescription } : {}),
  ...(entry.serviceAccountManagedByApp ? { serviceAccountManagedByApp: true } : {}),
});

/** What a search offers: the same choices as `PrincipalPicker`. */
export type PrincipalSearchOptions = {
  existing?: Principal[];
  target?: CloudResourceRef;
  allowPublic?: boolean;
  allowAuthenticated?: boolean;
  allowServiceAccounts?: boolean;
  /**
   * Whether a person finds the accounts of the shared agents that they manage. They do by default, but not with
   * `serviceAccountOwner`.
   */
  allowSharedAgents?: boolean;
  kinds?: readonly ("user" | "group")[];
  serviceAccountStatus?: ServiceAccountStatus;
  /** A filter, not the word of a result: finds only service accounts of the organization. A Code account is still found by its exact handle at `target`. */
  serviceAccountOwner?: "organization";
  /**
   * Of the accounts of people, an administrator also finds those that act with all rights of their person, and not their
   * own with rights of their own. Anybody else finds no account of a person.
   */
  personalAccountAccess?: "owner";
  /**
   * Also finds the signed-in person's own service accounts, before everything else, and offers them before anything is typed.
   * `"only"`: nothing but these.
   */
  ownAccounts?: boolean | "only";
  serviceAccountFilter?: (account: PrincipalPickerServiceAccount) => boolean;
  signedIn?: { label: string; description: string };
  takenReason?: (principal: Principal) => string | undefined;
  findServiceAccount?: (handle: string, signal: AbortSignal) => Promise<FoundServiceAccount | null>;
};

/** How many entries one search shows of each: the directory, and the person's own service accounts. */
export const RESULTS = 10;

/**
 * What a list of {@link RESULTS} entries shows of a search, in the order of the search. The person's own accounts leave
 * half of the list to everybody else, and an entry with exactly the searched name is not cut off.
 */
export const shortened = <T extends Pick<PrincipalSearchEntry, "label" | "own">>(entries: readonly T[], search: string): T[] => {
  const name = search.trim().toLowerCase();
  const exact = (entry: T) => entry.label.toLowerCase() === name;
  const byName = (group: readonly T[]) => [...group.filter(exact), ...group.filter((entry) => !exact(entry))];
  const others = byName(entries.filter((entry) => !entry.own));
  const own = byName(entries.filter((entry) => entry.own)).slice(0, Math.max(RESULTS / 2, RESULTS - others.length));
  const shown = new Set([...own, ...others.slice(0, RESULTS - own.length)]);
  return entries.filter((entry) => shown.has(entry));
};

/**
 * Searches the directory as the viewer may see it (`/api/accounts/entities`, 10 per search), or one exact Code handle
 * against the resource. The audiences come first where offered. Used by `PrincipalPicker` and the v2 access dialog.
 */
export async function searchPrincipals(
  search: string,
  options: PrincipalSearchOptions,
  signal: AbortSignal,
  locale: string,
): Promise<PrincipalSearchEntry[]> {
  const t = accessMessages.resolve([locale]).t;
  const entries: PrincipalSearchEntry[] = [];
  const addOwn = (accounts: readonly OwnAccount[]) => {
    for (const account of accounts)
      entries.push({
        principal: { type: "service_account", serviceAccountId: account.id },
        label: account.name,
        icon: "ti ti-robot",
        description: t.yourServiceAccount,
        serviceAccountOwner: "person",
        serviceAccountAccess: "own",
        own: true,
      });
  };
  if (options.allowAuthenticated !== false)
    entries.push({
      principal: { type: "authenticated" },
      label: options.signedIn?.label ?? principalLabel({ principal: { type: "authenticated" } }, locale),
      icon: "ti ti-lock-open-2",
      description: options.signedIn?.description,
    });
  if (options.allowPublic)
    entries.push({
      principal: { type: "public" },
      label: principalLabel({ principal: { type: "public" } }, locale),
      icon: "ti ti-world",
    });
  const handle = search.trim();
  const target = options.target;
  const find =
    options.findServiceAccount ??
    (target && options.allowServiceAccounts !== false
      ? (value: string, abort: AbortSignal) => findTargetServiceAccount(target, value, abort)
      : undefined);
  if (find && CODE_ACCOUNT_HANDLE_PATTERN.test(handle)) {
    const found = await find(handle, signal);
    if (found) {
      const account = {
        serviceAccountOwner: found.display.serviceAccountOwner ?? "code",
        serviceAccountAccess: found.display.serviceAccountAccess,
      };
      const display = serviceAccountKindDisplay(account, t);
      entries.push({
        principal: found.principal,
        label: found.display.displayName,
        icon: `ti ${display.icon}`,
        description: found.description ?? display.label,
        avatarHash: found.display.avatarHash,
        ...account,
        badge: t.codeServiceAccount,
      });
    }
  } else if (search.length >= 2) {
    const url = new URL("/api/accounts/entities", window.location.origin);
    url.searchParams.set("search", search);
    const kinds = (options.kinds ?? ["user", "group"]).join(",");
    url.searchParams.set("kinds", options.allowServiceAccounts !== false ? `${kinds},service_account` : kinds);
    if (options.allowServiceAccounts !== false && options.serviceAccountStatus) {
      url.searchParams.set("service_account_status", options.serviceAccountStatus);
    }
    if (options.allowServiceAccounts !== false && options.serviceAccountOwner) {
      url.searchParams.set("service_account_owner", options.serviceAccountOwner);
    }
    if (options.allowServiceAccounts !== false && options.allowSharedAgents !== undefined) {
      url.searchParams.set("shared_agents", String(options.allowSharedAgents));
    }
    if (options.allowServiceAccounts !== false && options.personalAccountAccess) {
      url.searchParams.set("personal_account_access", options.personalAccountAccess);
    }
    url.searchParams.set("per_page", String(RESULTS));
    // With a reason for listed principals, the server must return them too, so they can show greyed.
    const excluded = options.takenReason ? [] : (options.existing ?? []);
    const users = excluded.flatMap((p) => (p.type === "user" ? [p.userId] : []));
    const groups = excluded.flatMap((p) => (p.type === "group" ? [p.groupId] : []));
    const services = excluded.flatMap((p) => (p.type === "service_account" ? [p.serviceAccountId] : []));
    if (users.length) url.searchParams.set("exclude_user_ids", users.join(","));
    if (groups.length) url.searchParams.set("exclude_group_ids", groups.join(","));
    if (services.length) url.searchParams.set("exclude_service_account_ids", services.join(","));
    // The filter for accounts of the organization leaves the person's own ones out, so they are a question of their own.
    const [response, own] = await Promise.all([
      options.ownAccounts === "only" ? undefined : fetch(url, { signal, credentials: "same-origin" }),
      options.ownAccounts ? findOwnAccounts({ search, limit: RESULTS, without: services }, signal) : undefined,
    ]);
    if (response && !response.ok) throw new Error(response.statusText);
    addOwn(own?.accounts ?? []);
    const data: { items: Entity[] } = response ? await response.json() : { items: [] };
    for (const e of data.items) {
      if (e.kind === "user")
        entries.push({
          principal: { type: "user", userId: e.user.id },
          label: principalLabel({ principal: { type: "user", userId: e.user.id }, displayName: e.user.displayName || e.user.uid }, locale),
          avatarHash: e.user.avatarHash,
          icon: "ti ti-user",
          description: e.user.mail ?? e.user.uid,
        });
      else if (e.kind === "group")
        entries.push({
          principal: { type: "group", groupId: e.group.id },
          label: principalLabel(
            { principal: { type: "group", groupId: e.group.id }, displayName: e.group.name, groupLabel: e.group.label },
            locale,
          ),
          groupLabel: e.group.label,
          icon: "ti ti-users-group",
          description: [e.group.name, e.group.description].filter(Boolean).join(" · "),
        });
      else if (!options.serviceAccountFilter || options.serviceAccountFilter(e.serviceAccount)) {
        const account = e.serviceAccount;
        // Without a filter for the owner, the directory finds the person's own accounts as well, and nobody else's.
        if (options.ownAccounts && account.serviceAccountOwner === "person" && account.serviceAccountAccess === "own") {
          if (!own?.accounts.some(({ id }) => id === account.id)) addOwn([account]);
          continue;
        }
        const shown = serviceAccountKindDisplay(account, t);
        entries.push({
          principal: { type: "service_account", serviceAccountId: account.id },
          label: principalLabel(
            {
              principal: { type: "service_account", serviceAccountId: account.id },
              displayName: account.name,
            },
            locale,
          ),
          // Accounts of objects often share a name; their binding tells them apart.
          description:
            account.serviceAccountOwner === "object"
              ? [account.appId, account.resourceType, account.resourceId].filter(Boolean).join(" · ")
              : account.description ||
                (shown.label ?? (account.serviceAccountOwner === "person" ? t.organizationServiceAccount : undefined)),
          icon: `ti ${shown.icon}`,
          serviceAccountOwner: account.serviceAccountOwner,
          serviceAccountAccess: account.serviceAccountAccess,
          ...(account.description ? { serviceAccountDescription: account.description } : {}),
          ...(account.managedByApp ? { serviceAccountManagedByApp: true as const } : {}),
        });
      }
    }
  } else if (options.ownAccounts) {
    // Too short for the directory. The person's own accounts are few, so they stand there already.
    const listed = options.takenReason ? [] : (options.existing ?? []);
    const own = await findOwnAccounts(
      {
        search: search.trim(),
        limit: RESULTS,
        without: listed.flatMap((principal) => (principal.type === "service_account" ? [principal.serviceAccountId] : [])),
      },
      signal,
    );
    addOwn(own.accounts);
  }
  return entries;
}
