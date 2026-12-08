import { type AccountCategory, AppLoginStartResultSchema, AppLoginStatusSchema } from "@k2b/cloud/contracts";
import { cookies } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Field, Input, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import type { z } from "zod";
import { FREEIPA_APP_SIGN_IN_COOKIE, LOGIN_EMAIL_SIGN_IN_COOKIE } from "../app-approval/availability";
import { ApprovalError, approvalApi, approvalRequestOptions, checked, parsed, pollApproval } from "../app-approval/client";
import ApprovalFeedbackV2 from "../app-approval/FeedbackV2";
import { appApprovalMessages } from "../app-approval/messages";
import { VisitAction, VisitCode, VisitGap, VisitQuiet, VisitWaiting } from "../visitor.port";
import { afterSignInHref, confirmationRequestOptions } from "./login-redirect";
import { type SignInFrame, SignInTask } from "./SignInTask.port";

/**
 * Sign-in by the paired app: the account, then the code to compare while the app asks; the password or email link of
 * the same account stays one quiet link away.
 */
export default function AppLoginForm(props: {
  frame: SignInFrame;
  category: AccountCategory;
  redirectTo?: string;
  fallback?: { href: string; label: string };
  /** A shared workstation: the page remembers neither the account nor the method. */
  forget?: boolean;
}) {
  const locale = useLocale();
  const t = () => appApprovalMessages.resolve([locale()]).t;
  const [identifier, setIdentifier] = createSignal("");
  const [approvalRequest, setApprovalRequest] = createSignal<z.infer<typeof AppLoginStartResultSchema>>();
  const busy = () => startMutation.loading() || completeMutation.loading();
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
    setApprovalRequest(undefined);
  };
  const completeMutation = mutation.create({
    mutation: async (json: { requestId: string; browserSecret: string }, { abortSignal }) => {
      try {
        await checked(
          await approvalApi.login.complete.$post(
            { json },
            {
              ...approvalRequestOptions(abortSignal),
              ...confirmationRequestOptions(props.redirectTo),
            },
          ),
        );
      } catch (cause) {
        if (!disposed) {
          setApprovalRequest(undefined);
          if (cause instanceof ApprovalError && cause.code === "ACCOUNT_MISMATCH") setError(cause);
          else setMessage("uncertain");
        }
        throw cause;
      }
    },
  });
  const wait = (request: z.infer<typeof AppLoginStartResultSchema>) => {
    stop();
    setApprovalRequest(request);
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
          const outcome = await completeMutation.mutate(json);
          if (outcome !== "success") return false;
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
          setApprovalRequest(undefined);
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
  // client-only: resumes a sign-in this tab started, from its session storage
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
  const startMutation = mutation.create({
    onBefore: () => ({ intent: { request: approvalRequest(), identifier: identifier() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      if (intent.request || !intent.identifier.trim()) return;

      setError(undefined);
      setMessage(undefined);
      try {
        const request = await parsed(
          await approvalApi.login.start.$post(
            { json: { identifier: intent.identifier.trim(), category: props.category } },
            approvalRequestOptions(abortSignal),
          ),
          AppLoginStartResultSchema,
        );
        if (disposed) return;
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify(request));
        } catch {}
        wait(request);
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        if (!disposed) setError(cause);
        throw cause;
      }
    },
  });
  const start = async () => startMutation.mutate();
  // The password or email form for the same account, under the form's own action; not while a request starts.
  // a link like every other way out of a visitor form; following it drops the pending request
  const fallbackLink = () =>
    !busy() && props.fallback ? (
      <VisitQuiet href={props.fallback.href} onClick={clear}>
        {props.fallback.label}
      </VisitQuiet>
    ) : undefined;
  // the form stands apart and hidden; its fields and buttons name it, so no form box stands in the column
  const formId = createUniqueId();
  return (
    // while the app asks, the task waits for it alone: no kinds and no other ways
    <SignInTask frame={props.frame} alone={approvalRequest() !== undefined || signedIn()}>
      <ApprovalFeedbackV2 error={error()} />
      <Show when={message()}>
        {(key) => (
          <VisitGap>
            <Notice tone="warn" inset>
              <span role="status">{t()[key()]}</span>
            </Notice>
          </VisitGap>
        )}
      </Show>
      <Show
        when={!signedIn()}
        fallback={
          <VisitGap>
            <Notice tone="note" icon="circle-check" inset>
              <span role="status">{t().signedIn}</span>
            </Notice>
          </VisitGap>
        }
      >
        <Show
          when={approvalRequest()}
          fallback={
            <>
              <form
                id={formId}
                hidden
                onSubmit={(event) => {
                  event.preventDefault();
                  void start();
                }}
              />
              <VisitGap>
                <Field label={t().identifier} required>
                  <Input
                    form={formId}
                    icon="user"
                    value={identifier()}
                    onInput={setIdentifier}
                    placeholder={t().identifierPlaceholder}
                    autocomplete={props.forget ? "off" : "username"}
                    autocapitalize="off"
                    spellcheck={false}
                    maxLength={254}
                    autofocus
                  />
                </Field>
              </VisitGap>
              <VisitAction>
                <Button
                  variant="primary"
                  type="submit"
                  form={formId}
                  mutation={startMutation}
                  failed={false}
                  disabled={!identifier().trim()}
                >
                  {t().signIn}
                </Button>
              </VisitAction>
              {fallbackLink()}
            </>
          }
        >
          {(request) => (
            <>
              {/* the same code as on the phone, grouped by three like Cloud Login shows it; read out when it comes */}
              <VisitCode label={t().comparison} code={request().comparison} hint={t().waiting} />
              <VisitWaiting>{identifier().trim() ? `${t().waitingForApp} · ${identifier().trim()}` : t().waitingForApp}</VisitWaiting>
              <VisitAction>
                <Button
                  disabled={busy()}
                  onClick={() => {
                    clear();
                    setMessage(undefined);
                  }}
                >
                  {t().cancelWait}
                </Button>
              </VisitAction>
              {fallbackLink()}
            </>
          )}
        </Show>
      </Show>
    </SignInTask>
  );
}
