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
 * filled with the draft. When this tab has no room for the whole draft, the person stays on the page with what they
 * entered, and the answer is false.
 */
export const signInAgain = (intent: ReturnIntent, draft?: unknown): boolean => {
  // The draft stays in this tab only.
  try {
    if (draft !== undefined) window.sessionStorage.setItem(draftKey(intent), JSON.stringify(draft));
  } catch {
    return false;
  }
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
  return signInAgain(intent, draft) ? "left" : "no-room";
};

/** Takes the intent and the sign-in marker out of the address. */
const forgetIntent = (intent: ReturnIntent): void => {
  const url = new URL(window.location.href);
  if (url.searchParams.get(intent.key) !== intent.value) return;
  url.searchParams.delete(intent.key);
  url.searchParams.delete("reauthenticate");
  replaceUrl(url.pathname + url.search + url.hash);
};

/**
 * Set when the page was opened with `intent`, with the stored draft or `null`, and with whether the person comes from the
 * sign-in and not from the Back button. A reload finds the same until `forget` removes the intent, the sign-in marker and
 * the draft: call it once the draft is on the page or the person knows that it is not.
 */
export const readReturnIntent = (intent: ReturnIntent): { draft: unknown; signedIn: boolean; forget: () => void } | null => {
  const { searchParams } = new URL(window.location.href);
  if (searchParams.get(intent.key) !== intent.value) return null;
  let draft: unknown = null;
  try {
    const stored = window.sessionStorage.getItem(draftKey(intent));
    draft = stored === null ? null : JSON.parse(stored);
  } catch {}
  const forget = () => {
    forgetIntent(intent);
    try {
      window.sessionStorage.removeItem(draftKey(intent));
    } catch {}
  };
  return { draft, signedIn: searchParams.has("reauthenticate"), forget };
};

/** The same for a page that shows the draft at once. */
export const takeReturnIntent = (intent: ReturnIntent): { draft: unknown } | null => {
  const returned = readReturnIntent(intent);
  returned?.forget();
  return returned && { draft: returned.draft };
};
