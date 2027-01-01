import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { documentNavigate, replaceUrl } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, confirm, Dialog, Text, useToast } from "@k2b/ui/v2";
import { createSignal, onMount } from "solid-js";
import {
  isSignOutOthersRetry,
  type SignOutOthersResult,
  signInAgainHref,
  signOutOthers,
  signOutOthersRetryPath,
  withoutSignOutOthersRetry,
} from "../sign-out-others";
import { useAccountMessages } from "./AccountWorkspace";
import { useSecurityMessages } from "./security-messages";

/** What a new password did to the other sign-ins. */
export type PasswordChanged = "signed-out" | "sign-in-again" | "sign-out-failed";
export type SignOutOthers = ReturnType<typeof useSignOutOthers>;

/**
 * Ends the person's other sign-ins and says what came of it: after the question of "Sign out everywhere else", after a
 * new password, and after a reload that finds an unfinished try in the address. `dialog` must stand once in the screen.
 */
export const useSignOutOthers = (props: { onSignedOut: () => void }) => {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const toast = useToast();
  /** A message the person must read before the page goes on, with the deed that follows. */
  const [notice, setNotice] = createSignal<{ title: string; text: string; next: () => void } | null>(null);
  const request = mutation.create({ mutation: async (_: void) => signOutOthers() });

  const signedOut = (message: string) => {
    props.onSignedOut();
    toast(message, { status: "ok" });
  };
  // The address keeps the try from its start until it succeeds or the person closes it, so a reload asks again.
  const keepRetryInAddress = (keep: boolean): void => {
    const url = new URL(window.location.href);
    if (isSignOutOthersRetry(url.searchParams) === keep) return;
    replaceUrl(keep ? signOutOthersRetryPath(url.href) : withoutSignOutOthersRetry(url));
  };
  // This browser's sign-in ended as well: sign in again and come back to this page.
  const signInAgain = (title: string, text: string) => {
    keepRetryInAddress(false);
    setNotice({
      title,
      text,
      next: () => documentNavigate(signInAgainHref(normalizeRedirectTo(`${window.location.pathname}${window.location.search}`))),
    });
  };
  // A try found no browser sign-in here, so the other sign-ins may still be there: sign in, then this page asks again.
  const signInToFinish = (title: string) => {
    setNotice({
      title,
      text: t().signInToFinishSignOut,
      next: () => documentNavigate(signInAgainHref(signOutOthersRetryPath(window.location.href))),
    });
  };

  const run = async (title: string): Promise<void> => {
    for (;;) {
      keepRetryInAddress(true);
      const outcome = await request.mutate();
      // the page is gone
      if (outcome === "aborted") return;
      const result: SignOutOthersResult = (outcome === "success" && request.data()) || "no-answer";
      if (result === "signed-out") {
        keepRetryInAddress(false);
        return signedOut(words().signedOutOthers);
      }
      if (result === "signed-out-here-too") return signInAgain(title, words().signedOutHereToo);
      if (result === "sign-in-to-finish") return signInToFinish(title);
      if (!(await askToRetry(title, result === "failed" ? words().signOutOthersFailed : words().signOutOthersNoAnswer))) return;
    }
  };
  const askToRetry = async (title: string, description: string): Promise<boolean> => {
    keepRetryInAddress(true);
    const again = await confirm({ title, description, confirm: t().tryAgain, cancel: t().close });
    if (!again) keepRetryInAddress(false);
    return again;
  };

  // One at a time: a second press while one runs does nothing, and a password that changed meanwhile waits for its turn.
  let running: Promise<void> | undefined;
  const inTurn = (next: () => Promise<void>): void => {
    const turn = (running ?? Promise.resolve()).then(next).finally(() => {
      if (running === turn) running = undefined;
    });
    running = turn;
  };
  const ask = () => {
    if (running) return;
    inTurn(async () => {
      const sure = await confirm({
        title: words().signOutOthersTitle,
        description: words().signOutOthersWhat,
        confirm: t().signOut,
        cancel: t().cancel,
        danger: true,
      });
      if (sure) await run(words().signOutOthers);
    });
  };
  const retry = (title: string, description: string) =>
    inTurn(async () => {
      if (await askToRetry(title, description)) await run(title);
    });
  const passwordChanged = (outcome: PasswordChanged) => {
    if (outcome === "signed-out") signedOut(t().passwordChangedToast);
    else if (outcome === "sign-in-again") signInAgain(t().changePasswordTitle, t().passwordChangedSignInAgain);
    // The password is already changed here; only signing out the other sign-ins is tried again.
    else retry(t().changePasswordTitle, t().passwordChangedSignOutFailed);
  };

  // After a reload or a new sign-in, the address asks for the unfinished try again.
  onMount(() => {
    if (isSignOutOthersRetry(new URL(window.location.href).searchParams)) retry(words().signOutOthers, words().signOutOthersUnfinished);
  });

  const dialog = () => (
    <Dialog
      title={notice()?.title ?? ""}
      open={notice() !== null}
      dismissible={false}
      onOpenChange={(open) => {
        if (!open) notice()?.next();
      }}
      foot={
        <Button variant="primary" onClick={() => notice()?.next()}>
          {t().signInAgain}
        </Button>
      }
    >
      <Text>{notice()?.text}</Text>
    </Dialog>
  );

  return { ask, busy: request.loading, passwordChanged, dialog };
};
