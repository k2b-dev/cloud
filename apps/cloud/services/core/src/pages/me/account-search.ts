import { listApps } from "@k2b/cloud";
import {
  type CapabilityExecutionContext,
  type CloudResourceView,
  isPwaShellAvailable,
  UniversalSearchDataSchema,
  type UniversalSearchInput,
  UniversalSearchInputSchema,
  type User,
} from "@k2b/cloud/contracts";
import { type RequestAuthority, requestCaller } from "@k2b/cloud/server";
import { accountsAppService, appApproval, coreSettings, readAccountCategoryPolicy } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { approvalAvailability } from "../app-approval/availability";
import { canDeleteAccount, hasApprovalDevices, hasContactDetails, hasFreeIpaRequest, hasFreeIpaSignIn } from "./account-conditions";
import {
  ACCOUNT_SETTINGS,
  type AccountCondition,
  accountPages,
  accountSettingHref,
  accountWords,
  matchAccountSettings,
} from "./account-settings";
import { ACCOUNT_SEARCH_TAG } from "./paths";
import { sharedComputerSeconds } from "./shared-computer";

const REF_TYPE = "core.account.setting";
/** Without the filter the settings are guests between the results of the apps: from this length on, and only a few. */
const UNFILTERED_LENGTH = 3;
const UNFILTERED_SHARE = 4;

/**
 * The person who searches in their own browser, or in the mobile app. An API key, a service account, an OAuth client,
 * the Assistant and work in the background have no account pages to open, so they find nothing.
 */
const personAtBrowser = ({ authority, origin, via }: Pick<CapabilityExecutionContext, "authority" | "origin" | "via">) => {
  if (!authority || origin !== "http" || via) return null;
  const from = authority.actor.delegation;
  if (from?.credentialKind !== "session" || from.mandateId || from.workloadType || from.parentInvocationId) return null;
  const { account, person } = requestCaller(authority);
  return account.kind === "person" && person ? { user: person, actor: authority.actor } : null;
};

/** What the pages read to decide the same, and only for the conditions a search came across. */
const answers = ({
  user,
  actor,
}: {
  user: User;
  actor: RequestAuthority["actor"];
}): Record<AccountCondition, () => boolean | Promise<boolean>> => {
  const freeIpaEnabled = async () => Boolean(await coreSettings.get<boolean>("freeipa.enable"));
  return {
    expires: () => Boolean(user.accountExpires),
    contact: () => hasContactDetails(user),
    freeipa: async () => hasFreeIpaSignIn(user, await freeIpaEnabled()),
    "freeipa-request": async () => {
      if (user.provider !== "local") return false;
      const [requestsEnabled, enabled, categories, request] = await Promise.all([
        accountsAppService.accountRequest.isEnabled(),
        freeIpaEnabled(),
        readAccountCategoryPolicy(),
        accountsAppService.accountRequest.getPendingForUser({ userId: user.id }),
      ]);
      return hasFreeIpaRequest(user, { requestsEnabled, freeIpaEnabled: enabled, categories, pending: request !== null });
    },
    "shared-computer": async () => (await sharedComputerSeconds(actor)) !== null,
    "approval-devices": async () => hasApprovalDevices(user, approvalAvailability(await appApproval.config(false).catch(() => null))),
    "mobile-app": async () => isPwaShellAvailable(await listApps()),
    guest: () => canDeleteAccount(user),
  };
};

/** The settings of the person's own account pages: names and addresses, never a value. */
export const searchAccountSettings = async (
  context: Pick<CapabilityExecutionContext, "authority" | "origin" | "via" | "locale">,
  input: UniversalSearchInput,
): Promise<CloudResourceView[]> => {
  const searching = personAtBrowser(context);
  if (!searching) return [];
  const query = input.query.trim();
  const unfiltered = !input.refs && query !== "" && input.tags.length === 0;
  if (unfiltered && query.length < UNFILTERED_LENGTH) return [];
  const refs = input.refs && new Set(input.refs.flatMap((ref) => (ref.type === REF_TYPE ? [ref.id] : [])));
  const found = refs ? ACCOUNT_SETTINGS.filter((setting) => refs.has(setting.id)) : matchAccountSettings(query);
  const has = answers(searching);
  const needed = [...new Set(found.flatMap((setting) => setting.only ?? []))];
  const met = new Set((await Promise.all(needed.map(async (only) => ((await has[only]()) ? [only] : [])))).flat());
  const words = accountWords(context.locale);
  return found
    .filter((setting) => !setting.only || met.has(setting.only))
    .slice(0, unfiltered ? Math.ceil(input.limit / UNFILTERED_SHARE) : input.limit)
    .map((setting) => ({
      ref: { type: REF_TYPE, id: setting.id },
      tag: ACCOUNT_SEARCH_TAG,
      title: setting.name(words),
      context: `${words.account.account} · ${accountPages[setting.page].label(words.account)}`,
      icon: `ti ti-${setting.icon}`,
      // Below what every app found: a person who types a word mostly looks for a thing of their own.
      priority: 0,
      links: [{ rel: "open" as const, href: accountSettingHref(setting) }],
    }));
};

export const accountSettingQueries = {
  "account.setting.search": {
    title: "Find a setting of the own account",
    description:
      "Find where a setting of the signed-in person's own account stands. Answers only a person searching in the browser; every other caller gets an empty list.",
    input: UniversalSearchInputSchema,
    data: UniversalSearchDataSchema,
    openWorld: false,
    // Code never searches as a person at the browser, so it would only ever get an empty list.
    code: false,
    universalSearch: {
      lookup: true,
      tags: [{ tag: ACCOUNT_SEARCH_TAG, title: "My account", description: "Find a setting of your account.", aliases: ["profil"] }],
    },
    run: async (input: UniversalSearchInput, context: CapabilityExecutionContext) =>
      ok({ data: await searchAccountSettings(context, input) }),
  },
} as const;
