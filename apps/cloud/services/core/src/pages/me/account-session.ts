import { signOutBrowserSession } from "@k2b/cloud/browser/session";
import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { documentNavigate } from "@k2b/ssr/nav";

export const signOutCurrentSession = async (
  userId: string,
  errorMessage = "Sign out failed. Please try again.",
  returnTo?: string,
): Promise<void> => {
  await signOutBrowserSession(userId, errorMessage);
  const redirectTo = normalizeRedirectTo(returnTo);
  // the sign-in page says "signed out" in place of its sentence
  documentNavigate(`/auth/login?${new URLSearchParams(redirectTo ? { signedOut: "1", redirectTo } : { signedOut: "1" })}`);
};
