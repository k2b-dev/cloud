import { apiClient } from "@k2b/cloud/clients/core";
import { accountCategory } from "@k2b/cloud/contracts";
import { cookies } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Field, Input } from "@k2b/ui/v2";
import { createSignal, createUniqueId, onMount, Show } from "solid-js";
import { LOGIN_EMAIL_SIGN_IN_COOKIE } from "../app-approval/availability";
import { signInAgainHref } from "../sign-out-others";
import { VisitAction, VisitEmphasis, VisitFields, VisitGap, VisitQuiet } from "../visitor.port";
import { afterSignInHref, confirmationRequestOptions } from "./login-redirect";
import { authMessages } from "./messages";
import { type SignInFrame, SignInTask } from "./SignInTask.port";

/**
 * Sign-in with an email link: the address, then "Schau in dein Postfach" with the code from the email; a link from the
 * email (`token`) is checked at once.
 */
export default function GuestLoginForm(props: {
  frame: SignInFrame;
  redirectTo?: string;
  token?: string;
  allowSelfRegistration: boolean;
  category?: "guest" | "login";
  /** A shared workstation: the page remembers neither the address nor the method. */
  forget?: boolean;
}) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [email, setEmail] = createSignal("");
  const [tokenInput, setTokenInput] = createSignal(props.token ?? "");
  const [showTokenInput, setShowTokenInput] = createSignal(!!props.token);

  const emailMutation = mutations.create({
    mutation: async () => {
      const res = await apiClient.auth["email-login"].$post(
        {
          json: { email: email(), redirectTo: props.redirectTo, category: props.category },
        },
        confirmationRequestOptions(props.redirectTo),
      );
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error((data.message as string) ?? t().requestFailed);
    },
    onSuccess: () => setShowTokenInput(true),
  });

  const tokenMutation = mutations.create({
    mutation: async () => {
      const res = await apiClient.auth["verify-token"].$post(
        {
          json: { token: tokenInput() },
        },
        confirmationRequestOptions(props.redirectTo),
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message ?? t().invalidToken);
      }
      const data = await res.json();
      if (!("user" in data)) throw new Error(t().invalidToken);
      return data.user;
    },
    onSuccess: (user) => {
      // A clicked mail link has no category prop; remember the verified account's category.
      const category = accountCategory(user);
      if (!props.forget) {
        cookies.writeCookie("login_method", category);
        if (category === "login") cookies.writeCookie(LOGIN_EMAIL_SIGN_IN_COOKIE, "1");
      }
      window.location.href = afterSignInHref(props.redirectTo);
    },
  });

  onMount(() => {
    if (props.token) tokenMutation.mutate({});
  });

  const loading = () => emailMutation.loading() || tokenMutation.loading();

  // the forms stand apart and hidden; their fields and buttons name them, so no form box stands in the column
  const codeFormId = createUniqueId();
  const emailFormId = createUniqueId();
  // the address that was sent to, said in the heading's sentence; a link from the email has none
  const sentTo = () => (props.token ? undefined : email().trim());
  return (
    <Show
      when={!showTokenInput()}
      fallback={
        <SignInTask
          frame={props.frame}
          title={sentTo() ? t().checkInbox : undefined}
          lede={sentTo() ? <VisitEmphasis text={t().linkSentLede({ address: sentTo()! })} part={sentTo()!} /> : undefined}
          alone
        >
          <form
            id={codeFormId}
            hidden
            onSubmit={(e) => {
              e.preventDefault();
              tokenMutation.mutate({});
            }}
          />
          <VisitGap>
            <Field label={t().codeFromEmail} hint={t().noMailHint} error={tokenMutation.error()?.message}>
              <Input
                form={codeFormId}
                icon="key"
                value={tokenInput()}
                onInput={setTokenInput}
                placeholder={t().loginCode}
                autocomplete="one-time-code"
                spellcheck={false}
                autocapitalize="off"
                autofocus={!props.token}
              />
            </Field>
          </VisitGap>
          <VisitAction>
            <Button variant="primary" type="submit" form={codeFormId} busy={loading()}>
              {t().verify}
            </Button>
          </VisitAction>
          <VisitQuiet
            href={signInAgainHref(props.redirectTo)}
            back
            onClick={(event) => {
              if (props.token) return;
              event.preventDefault();
              setShowTokenInput(false);
            }}
          >
            {t().otherAddress}
          </VisitQuiet>
        </SignInTask>
      }
    >
      <SignInTask frame={props.frame}>
        <form
          id={emailFormId}
          hidden
          onSubmit={(e) => {
            e.preventDefault();
            emailMutation.mutate({});
          }}
        />
        <VisitGap>
          <VisitFields>
            <Field
              label={t().emailOrUsername}
              hint={props.allowSelfRegistration ? t().selfRegistrationHint : t().existingAccountHint}
              error={emailMutation.error()?.message}
            >
              <Input
                form={emailFormId}
                icon="mail"
                value={email()}
                onInput={setEmail}
                placeholder={t().emailOrUsernamePlaceholder}
                autocomplete={props.forget ? "off" : "username"}
                autocapitalize="off"
                spellcheck={false}
                autofocus
              />
            </Field>
          </VisitFields>
        </VisitGap>
        <VisitAction>
          <Button variant="primary" type="submit" form={emailFormId} icon="send" busy={loading()}>
            {t().sendLoginLink}
          </Button>
        </VisitAction>
      </SignInTask>
    </Show>
  );
}
