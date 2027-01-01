import { apiClient } from "@k2b/cloud/clients/core";

/**
 * How ending the person's other sign-ins went:
 * - `signed-out`: they ended, and this browser stays signed in.
 * - `signed-out-here-too`: they ended, and this browser has to sign in again.
 * - `sign-in-to-finish`: this try ended nothing, because this browser has no usable sign-in (any more).
 * - `failed`: Cloud answered that it did not work.
 * - `no-answer`: nobody knows whether it worked.
 */
export type SignOutOthersResult = "signed-out" | "signed-out-here-too" | "sign-in-to-finish" | "failed" | "no-answer";

/** Ends the person's other sign-ins. Repeating it after any result is safe: what already ended stays ended. */
export const signOutOthers = async (): Promise<SignOutOthersResult> => {
  const res = await apiClient.me["sign-ins"]["sign-out-others"].$post({}).catch(() => null);
  if (!res) return "no-answer";
  // A lost answer to an earlier try can end this browser's sign-in too; only signing in again helps then.
  // Without a browser sign-in, a request can fall back to a mobile app session, which the route refuses with 403.
  // The route's typed answers omit the 401 its auth middleware sends, and what a gateway answers in its place.
  const status: number = res.status;
  if (status === 401 || status === 403) return "sign-in-to-finish";
  const body: unknown = await res.json().catch(() => null);
  const answer = body && typeof body === "object" ? body : {};
  if (res.ok) return "signInAgain" in answer ? (answer.signInAgain ? "signed-out-here-too" : "signed-out") : "no-answer";
  // Only Cloud's own refusal says that it did not work; a gateway's error can hide an answer.
  return status < 500 || ("code" in answer && answer.code === "SIGN_OUT_OTHERS_FAILED") ? "failed" : "no-answer";
};

export type SignOutOthersOutcome = "signed-out" | "sign-in-again" | "failed";

/** The same for the sign-in pages, which only tell whether the person goes on, signs in or tries again. */
export const retrySignOutOthers = async (): Promise<SignOutOthersOutcome> => {
  const result = await signOutOthers();
  if (result === "signed-out") return "signed-out";
  return result === "failed" || result === "no-answer" ? "failed" : "sign-in-again";
};

/** The sign-in page that brings the person back to `redirectTo`. */
export const signInAgainHref = (redirectTo: string | null | undefined): string =>
  redirectTo ? `/auth/login?${new URLSearchParams({ redirectTo })}` : "/auth/login";

const RETRY_PARAM = "signOutOthers";

/** Whether a page opens at the sign-out retry, after a reload, a new sign-in or the terms confirmation. */
export const isSignOutOthersRetry = (params: URLSearchParams): boolean => params.get(RETRY_PARAM) === "retry";

/** The address without the retry, once a page has taken it over. */
export const withoutSignOutOthersRetry = (url: URL): string => {
  url.searchParams.delete(RETRY_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
};

/** This page's address at the retry. A used reset token is dropped. */
export const signOutOthersRetryPath = (href: string): string => {
  const url = new URL(href);
  url.searchParams.delete("token");
  url.searchParams.set(RETRY_PARAM, "retry");
  return `${url.pathname}${url.search}`;
};
