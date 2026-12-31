import { documentNavigate, replaceUrl } from "@k2b/ssr/nav";
import { confirm } from "@k2b/ui/v2";

/** The stable codes Cloud answers when new access needs a recent browser sign-in. */
export class SignInNeededError extends Error {
  constructor(readonly code: "REAUTHENTICATE" | "BROWSER_SIGN_IN_REQUIRED") {
    super(code);
  }
}

/** Throws SignInNeededError for those codes; any other failure stays the caller's. */
export const throwIfSignInNeeded = async (res: { status: number; json: () => Promise<unknown> }): Promise<void> => {
  if (res.status !== 403) return;
  const body = await res.json().catch(() => null);
  const code = body && typeof body === "object" && "code" in body ? body.code : null;
  if (code === "REAUTHENTICATE" || code === "BROWSER_SIGN_IN_REQUIRED") throw new SignInNeededError(code);
};

type ReturnIntent = { key: string; value: string };

const draftKey = (intent: ReturnIntent) => `k2b:confirm-identity:${intent.key}=${intent.value}`;

/**
 * Signs in again and comes back to this page with `intent`, so the island reopens the dialog the person started from,
 * filled with the draft. Keeps the first of `drafts` that this tab has room for. When it has none for any of them, the
 * person stays on the page with what they entered, and the answer is false.
 */
export const signInAgain = (intent: ReturnIntent, drafts: readonly unknown[]): boolean => {
  // The draft stays in this tab only.
  const kept = drafts.some((draft) => {
    try {
      window.sessionStorage.setItem(draftKey(intent), JSON.stringify(draft));
      return true;
    } catch {
      return false;
    }
  });
  if (drafts.length > 0 && !kept) return false;
  const here = new URL(window.location.href);
  here.searchParams.set(intent.key, intent.value);
  const target = new URL(here);
  target.searchParams.set("reauthenticate", "1");
  // Whoever goes back in the browser instead of signing in finds the same dialog. A page that the browser kept still
  // shows it, and only its address has to forget the intent.
  replaceUrl(here.pathname + here.search + here.hash);
  window.addEventListener("pageshow", ({ persisted }) => persisted && forgetIntent(intent), { once: true });
  documentNavigate(`/auth/login?${new URLSearchParams({ redirectTo: target.pathname + target.search })}`);
  return true;
};

/**
 * Asks first, then signs in again with `draft`. Cancel keeps the person on the page, and so does a tab without room for the
 * draft. The caller then shows the form again, because what was entered exists only there.
 */
export const confirmIdentity = async (
  message: string,
  intent: ReturnIntent,
  labels: { title: string; confirm: string },
  draft?: unknown,
): Promise<"left" | "cancelled" | "no-room"> => {
  const confirmed = await confirm({ title: labels.title, description: message, confirm: labels.confirm });
  if (!confirmed) return "cancelled";
  return signInAgain(intent, draft === undefined ? [] : [draft]) ? "left" : "no-room";
};

/** Takes the intent and the sign-in marker out of the address. False when it was not there. */
const forgetIntent = (intent: ReturnIntent): boolean => {
  const url = new URL(window.location.href);
  if (url.searchParams.get(intent.key) !== intent.value) return false;
  url.searchParams.delete(intent.key);
  url.searchParams.delete("reauthenticate");
  replaceUrl(url.pathname + url.search + url.hash);
  return true;
};

/**
 * Set once when the page was opened with `intent`, with the stored draft or `null`, and with whether the person comes from
 * the sign-in and not from the Back button. Removes the intent, the sign-in marker and the draft, so a reload does not
 * reopen the dialog.
 */
export const takeReturnIntent = (intent: ReturnIntent): { draft: unknown; signedIn: boolean } | null => {
  const signedIn = new URL(window.location.href).searchParams.has("reauthenticate");
  if (!forgetIntent(intent)) return null;
  let draft: unknown = null;
  try {
    const stored = window.sessionStorage.getItem(draftKey(intent));
    window.sessionStorage.removeItem(draftKey(intent));
    draft = stored === null ? null : JSON.parse(stored);
  } catch {}
  return { draft, signedIn };
};
