import { announceSessionChange } from "@k2b/ssr/nav";

/** The browser session the last page of this origin showed; every tab reads and writes it. */
export const SESSION_EPOCH_KEY = "cloud:nav-session";

/**
 * Called by every page with its browser session (or none when signed out). A page that shows another session than
 * the last one did follows a sign-in, a sign-out, an account switch or a renewal somewhere: every tab drops the page
 * requests it started under the old session. Storage that is blocked announces nothing; the shell signature, which
 * carries the session, still keeps an old page from being shown.
 */
export const noteBrowserSession = (sid: string | undefined): void => {
  const current = sid ?? "";
  try {
    if (window.localStorage.getItem(SESSION_EPOCH_KEY) === current) return;
    window.localStorage.setItem(SESSION_EPOCH_KEY, current);
  } catch {
    return;
  }
  announceSessionChange();
};
