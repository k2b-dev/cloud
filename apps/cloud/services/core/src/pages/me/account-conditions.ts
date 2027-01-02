import type { AccountCategoryPolicy, UserProfile, UserProvider } from "@k2b/cloud/contracts";
import type { ApprovalAvailability } from "../app-approval/availability";

/**
 * Who has which part of the account pages. The pages ask here before they show a part, and the search for a setting asks
 * here before it names one, so nobody finds a setting that their pages do not have.
 */

/** Phone, address and employee type come from FreeIPA. */
export const hasContactDetails = (user: { provider: UserProvider }): boolean => user.provider === "ipa";

/** The password and the SSH keys of a FreeIPA account, while the installation is connected to FreeIPA. */
export const hasFreeIpaSignIn = (user: { provider: UserProvider }, freeIpaEnabled: boolean): boolean =>
  user.provider === "ipa" && freeIpaEnabled;

/** A local account may ask for a FreeIPA account while the installation takes requests, and may always withdraw one. */
export const hasFreeIpaRequest = (
  user: { provider: UserProvider },
  offer: { requestsEnabled: boolean; freeIpaEnabled: boolean; categories: AccountCategoryPolicy; pending: boolean },
): boolean =>
  user.provider === "local" && ((offer.requestsEnabled && offer.freeIpaEnabled && offer.categories.freeipa.enabled) || offer.pending);

/** Pairing and removing the devices of the sign-in app: administrators always, everyone else once it is set up. */
export const hasApprovalDevices = (user: { roles: readonly string[] }, availability: ApprovalAvailability): boolean =>
  user.roles.includes("admin") || availability === "configured";

/** Only guests delete their account themselves. */
export const canDeleteAccount = (user: { profile: UserProfile }): boolean => user.profile === "guest";
