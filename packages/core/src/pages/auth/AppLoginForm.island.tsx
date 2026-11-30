import { watchSessionRequests } from "@k2b/cloud/browser/session";
import { type AccountCategory, AppLoginStartResultSchema, AppLoginStatusSchema } from "@k2b/cloud/contracts";
import { cookies } from "@k2b/stdlib/browser";
import { Button, ButtonLink, NoticeCard, Placeholder, TextInput, useLocale } from "@k2b/ui";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { z } from "zod";
import { FREEIPA_APP_SIGN_IN_COOKIE, LOGIN_EMAIL_SIGN_IN_COOKIE } from "../app-approval/availability";
import { ApprovalError, approvalApi, approvalRequestOptions, checked, parsed, pollApproval } from "../app-approval/client";
import ApprovalFeedback from "../app-approval/Feedback";
import { appApprovalMessages } from "../app-approval/messages";
import { afterSignInHref, confirmationRequestOptions } from "./login-redirect";

export default function AppLoginForm(props: {
  category: AccountCategory;
  redirectTo?: string;
  fallback?: { href: string; label: string };
  setupHint?: string;
  /** A shared workstation: the page remembers neither the account nor the method. */
  forget?: boolean;
}) {
  // A sign-in here tells every other tab at once, before this page navigates.
  onMount(() => watchSessionRequests());
  const locale = useLocale();
  const t = () => appApprovalMessages.resolve([locale()]).t;
  const [identifier, setIdentifier] = createSignal("");
  const [pending, setPending] = createSignal<z.infer<typeof AppLoginStartResultSchema>>();
  const [busy, setBusy] = createSignal(false);
  // Terminal: the session exists and navigation has started. The form must not return.
  const [signedIn, setSignedIn] = createSignal(false);
  const [error, setError] = createSignal<unknown>();
  const [message, setMessage] = createSignal<"expired" | "denied" | "uncertain" | "retrying">();
  const storageKey = `cloud.app-login:${props.category}:${props.redirectTo ?? "/"}`;
  let stop = () => {};
  let disposed = false;
  // Only the initiating tab retains this bearer secret, never URLs or the app.
  const forget = () => {
    try {
      window.sessionStorage.removeItem(storageKey);
    } catch {}
  };
  const clear = () => {
    stop();
    forget();
    setPending(undefined);
  };
  const wait = (request: z.infer<typeof AppLoginStartResultSchema>) => {
    stop();
    setPending(request);
    stop = pollApproval(
      async (signal) => {
        if (Date.parse(request.expiresAt) <= Date.now()) {
          clear();
          setMessage("expired");
          return false;
        }
        const json = { requestId: request.requestId, browserSecret: request.browserSecret };
        const status = await parsed(await approvalApi.login.status.$post({ json }, approvalRequestOptions(signal)), AppLoginStatusSchema);
        if (signal.aborted) return false;
        setMessage(undefined);
        if (status.state === "pending") return true;
        // Remove before the one-use completion. A lost response must never be retried after reload.
        forget();
        if (status.state === "approved") {
          setBusy(true);
          try {
            await checked(
              await approvalApi.login.complete.$post(
                { json },
                { ...approvalRequestOptions(), ...confirmationRequestOptions(props.redirectTo) },
              ),
            );
          } catch (cause) {
            if (!disposed) {
              setBusy(false);
              setPending(undefined);
              if (cause instanceof ApprovalError && cause.code === "ACCOUNT_MISMATCH") setError(cause);
              else setMessage("uncertain");
            }
            return false;
          }
          if (!disposed) {
            setSignedIn(true);
            // Reopen this account type next time; a FreeIPA browser also keeps the app ahead of the password.
            if (!props.forget) {
              cookies.writeCookie("login_method", props.category === "freeipa" ? "ipa" : props.category);
              if (props.category === "freeipa") cookies.writeCookie(FREEIPA_APP_SIGN_IN_COOKIE, "1");
            }
            if (props.category === "login") cookies.deleteCookie(LOGIN_EMAIL_SIGN_IN_COOKIE);
            window.location.assign(afterSignInHref(props.redirectTo));
          }
        } else {
          setPending(undefined);
          setMessage(status.state === "denied" ? "denied" : status.state === "expired" ? "expired" : "uncertain");
        }
        return false;
      },
      (cause) => {
        if (cause instanceof ApprovalError && cause.status >= 400 && cause.status < 500 && cause.status !== 429) {
          clear();
          setError(cause);
          return false;
        }
        setMessage("retrying");
        return true;
      },
      request.pollAfterSeconds,
      // The status endpoint holds a pending request until the decision lands.
      { immediate: true },
    );
  };
  onMount(() => {
    try {
      const saved = AppLoginStartResultSchema.safeParse(JSON.parse(window.sessionStorage.getItem(storageKey) || "null"));
      if (saved.success && Date.parse(saved.data.expiresAt) > Date.now()) wait(saved.data);
      else forget();
    } catch {
      forget();
    }
  });
  onCleanup(() => {
    disposed = true;
    stop();
  });
  const start = async () => {
    if (busy() || pending() || !identifier().trim()) return;
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const request = await parsed(
        await approvalApi.login.start.$post(
          { json: { identifier: identifier().trim(), category: props.category } },
          approvalRequestOptions(),
        ),
        AppLoginStartResultSchema,
      );
      if (disposed) return;
      try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(request));
      } catch {}
      wait(request);
    } catch (cause) {
      if (!disposed) setError(cause);
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  return (
    <section class="flex flex-col gap-3">
      <ApprovalFeedback error={error()} />
      <Show when={message()}>
        {(key) => (
          <NoticeCard tone={key() === "retrying" ? "info" : "warning"}>
            <p role="status">{t()[key()]}</p>
          </NoticeCard>
        )}
      </Show>
      <Show when={!signedIn()} fallback={<Placeholder state="loading" title={t().signedIn} />}>
        <Show
          when={pending()}
          fallback={
            <form
              class="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void start();
              }}
            >
              <TextInput
                class="auth-login-identifier"
                label={t().identifier}
                placeholder={t().identifierPlaceholder}
                value={identifier}
                onValueChange={setIdentifier}
                autocomplete={props.forget ? "off" : "username"}
                icon=""
                activeIcon=""
                required
                maxLength={254}
              />
              <Button type="submit" class="auth-login-action w-full justify-center" loading={busy()} disabled={!identifier().trim()}>
                {t().signIn}
              </Button>
            </form>
          }
        >
          {(request) => (
            <div class="flex flex-col gap-5">
              <div class="text-center" role="status" aria-live="polite">
                <p class="text-sm text-dimmed">{t().waiting}</p>
                <span class="sr-only">{t().comparison}</span>
                {/* Grouped by three like Cloud Login shows it, so the two codes read the same at a glance. */}
                <p class="flex justify-center gap-4 py-6 text-4xl sm:text-5xl font-mono tabular-nums tracking-widest">
                  <For each={request().comparison.match(/.{1,3}/g) ?? [request().comparison]}>{(group) => <span>{group}</span>}</For>
                </p>
              </div>
              <Button
                variant="secondary"
                disabled={busy()}
                onClick={() => {
                  clear();
                  setMessage(undefined);
                }}
              >
                {t().cancelWait}
              </Button>
            </div>
          )}
        </Show>
      </Show>
      <Show when={!busy() ? props.fallback : undefined}>
        {(fallback) => (
          <ButtonLink href={fallback().href} variant="ghost" class="auth-login-alternative w-full justify-center" onClick={clear}>
            {fallback().label}
          </ButtonLink>
        )}
      </Show>
      <Show when={!pending() && props.setupHint}>
        <p class="text-xs text-center text-dimmed">{props.setupHint}</p>
      </Show>
    </section>
  );
}
