import { isStoredAsCode } from "../_internal/stored-service-account";
import type { ServiceAccount, ServiceAccountOwnerWord } from "../contracts/shared";

/**
 * What the rules for access ask about a service account: who owns it, whose rights it uses, and which app looks after
 * it. Every account that Cloud loads has these facts.
 */
type Owned = Pick<ServiceAccount, "owner" | "managedBy">;

/**
 * The account of a Code. It acts only through the mandate of its Code. One whose Code is gone has no manager any more, and
 * one from very long ago not even an owner: Cloud recognizes it by what it has stored about the account.
 */
export const isCodeAccount = (account: Pick<ServiceAccount, "managedBy">): boolean =>
  isStoredAsCode(account) || (account.managedBy?.appId === "core" && account.managedBy.for?.type === "core.code");

/** The account has no rights of its own and uses all current rights of the person who owns it. */
export const usesOwnerRights = (account: Pick<ServiceAccount, "access">): boolean => account.access === "owner";

/**
 * The person whose current rights this account uses, such as the account of a personal key or of a personal agent, or
 * null for an account with rights of its own.
 */
export const actsForPersonId = (account: Pick<ServiceAccount, "owner" | "access">): string | null =>
  account.access === "owner" && account.owner.kind === "person" ? account.owner.userId : null;

/** A person gave this account rights of its own: it reaches only what this person shared with it, and what is public. */
export const isOwnAccountOfPerson = (account: Pick<ServiceAccount, "owner" | "access">): boolean =>
  account.owner.kind === "person" && account.access === "own";

/** Created by hand and owned by the organization: it disappears neither with a person nor with an object or an app. */
export const isOrganizationAccount = (account: Owned): boolean =>
  account.owner.kind === "organization" && account.managedBy === null && !isCodeAccount(account);

/**
 * An app itself signs in with this account; an app can have several. The Code of an app is not one, although it belongs to
 * the app too. `signInAccountOfAppSql()` asks the same in a query.
 */
export const isSignInAccountOfApp = (account: Pick<ServiceAccount, "appId" | "resourceType" | "resourceId">): boolean =>
  account.resourceType === "cloud.app" && account.resourceId === account.appId;

/** Belongs to one object or to an app, and ends with it. The account of a Code has rules of its own, so it is not one. */
export const isAccountOfObject = (account: Owned): boolean => account.owner.kind === "resource" && !isCodeAccount(account);

/**
 * Whose account it is, as `serviceAccountOwner` names it in a list: what a person reads beside the name. Never decide about
 * access with it. The account with which an app signs in is one of an object, and an account of Code whose Code is gone stays
 * `code`. `serviceAccountOwnerWordSql()` says the same in a query.
 */
export const serviceAccountOwnerWord = (account: Owned): ServiceAccountOwnerWord =>
  isCodeAccount(account) ? "code" : account.owner.kind === "resource" ? "object" : account.owner.kind;
