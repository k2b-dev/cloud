import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { documentNavigate, replaceUrl } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Dialog, Text, useToast } from "@k2b/ui/v2";
import { createSignal, onMount, Show } from "solid-js";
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

/** What the window says now, and what its buttons do. Without `cancel`, there is only one way on. */
type Step = { title: string; text: string; confirm: string; act: () => void; cancel?: string; close: () => void; question?: boolean };

/**
 * Ends the person's other sign-ins and says what came of it: after the question of "Sign out everywhere else", after a
 * new password, and after a reload that finds an unfinished try in the address. `dialog` must stand once in the screen.
 *
 * The question, the wait and the answer share one window that stays open meanwhile. So no other window can open before
 * the answer comes, and the answer never opens above one.
 */
export const useSignOutOthers = (props: { onSignedOut: () => void }) => {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const toast = useToast();
  const [open, setOpen] = createSignal(false);
  // kept while the window closes, so its words do not vanish before it does
  const [step, setStep] = createSignal<Step>();
  const request = mutation.create({ mutation: async (_: void) => signOutOthers() });

  const show = (next: Step) => {
    setStep(next);
    setOpen(true);
  };
  const signedOut = (message: string) => {
    setOpen(false);
    props.onSignedOut();
    toast(message, { status: "ok" });
  };
  // The address keeps the try from its start until it succeeds or the person closes it, so a reload asks again.
  const keepRetryInAddress = (keep: boolean): void => {
    const url = new URL(window.location.href);
    if (isSignOutOthersRetry(url.searchParams) === keep) return;
    replaceUrl(keep ? signOutOthersRetryPath(url.href) : withoutSignOutOthersRetry(url));
  };
  // The person must read this before the page goes on, so every way out of the window leads to the sign-in.
  const showSignIn = (title: string, text: string, target: () => string | undefined) => {
    const next = () => documentNavigate(signInAgainHref(target()));
    show({ title, text, confirm: t().signInAgain, act: next, close: next });
  };
  // This browser's sign-in ended as well: sign in again and come back to this page.
  const signInAgain = (title: string, text: string) => {
    keepRetryInAddress(false);
    showSignIn(title, text, () => normalizeRedirectTo(`${window.location.pathname}${window.location.search}`));
  };
  const askToRetry = (title: string, text: string) => {
    keepRetryInAddress(true);
    show({
      title,
      text,
      confirm: t().tryAgain,
      act: () => void run(title),
      cancel: t().close,
      close: () => {
        keepRetryInAddress(false);
        setOpen(false);
      },
    });
  };

  const run = async (title: string): Promise<void> => {
    if (request.loading()) return;
    keepRetryInAddress(true);
    const outcome = await request.mutate();
    // the page is gone
    if (outcome === "aborted") return;
    const result: SignOutOthersResult = (outcome === "success" && request.data()) || "no-answer";
    switch (result) {
      case "signed-out":
        keepRetryInAddress(false);
        return signedOut(words().signedOutOthers);
      case "signed-out-here-too":
        return signInAgain(title, words().signedOutHereToo);
      // The try found no browser sign-in here, so the other sign-ins may still be there: sign in, then this page asks again.
      case "sign-in-to-finish":
        return showSignIn(title, t().signInToFinishSignOut, () => signOutOthersRetryPath(window.location.href));
      case "failed":
        return askToRetry(title, words().signOutOthersFailed);
      case "no-answer":
        return askToRetry(title, words().signOutOthersNoAnswer);
    }
  };

  const ask = () =>
    show({
      title: words().signOutOthersTitle,
      text: words().signOutOthersWhat,
      confirm: t().signOut,
      act: () => void run(words().signOutOthers),
      cancel: t().cancel,
      close: () => setOpen(false),
      question: true,
    });
  const passwordChanged = (outcome: PasswordChanged) => {
    if (outcome === "signed-out") signedOut(t().passwordChangedToast);
    else if (outcome === "sign-in-again") signInAgain(t().changePasswordTitle, t().passwordChangedSignInAgain);
    // The password is already changed here; only signing out the other sign-ins is tried again.
    else askToRetry(t().changePasswordTitle, t().passwordChangedSignOutFailed);
  };

  // After a reload or a new sign-in, the address asks for the unfinished try again.
  onMount(() => {
    if (isSignOutOthersRetry(new URL(window.location.href).searchParams))
      askToRetry(words().signOutOthers, words().signOutOthersUnfinished);
  });

  const dialog = () => (
    <Dialog
      title={step()?.title ?? ""}
      open={open()}
      busy={request.loading()}
      dismissible={false}
      onOpenChange={(next) => {
        if (!next) step()?.close();
      }}
      foot={
        <>
          <Show when={step()?.cancel}>
            {(cancel) => (
              <Button disabled={request.loading()} onClick={() => step()?.close()}>
                {cancel()}
              </Button>
            )}
          </Show>
          <Button variant="primary" danger={step()?.question} busy={request.loading()} onClick={() => step()?.act()}>
            {step()?.confirm}
          </Button>
        </>
      }
    >
      {/* an answer takes the place of the question in the open window, so a screen reader has to be told */}
      <Show when={step()} keyed>
        {(now) => (
          <Text>
            <span role={now.question ? undefined : "alert"}>{now.text}</span>
          </Text>
        )}
      </Show>
    </Dialog>
  );

  return { ask, passwordChanged, dialog };
};
