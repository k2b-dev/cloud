import { apiClient } from "@k2b/cloud/clients/core";
import { cookies } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Field, Input, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, Show } from "solid-js";
import { FREEIPA_APP_SIGN_IN_COOKIE } from "../app-approval/availability";
import { VisitAction, VisitFields, VisitGap } from "../visitor.port";
import { afterSignInHref, confirmationRequestOptions } from "./login-redirect";
import { authMessages, signInFailure } from "./messages";
import { type SignInFrame, SignInTask } from "./SignInTask";

/** Sign-in with a FreeIPA account: the name and the password; a wrong one is said at the password in the page's language. */
export default function LoginForm(props: {
  frame: SignInFrame;
  redirectTo?: string;
  showBanner?: boolean;
  defaultUsername?: string;
  appName?: string;
  /** A shared workstation: the page remembers neither the username nor the method. */
  forget?: boolean;
}) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [username, setUsername] = createSignal(props.defaultUsername ?? "");
  const [password, setPassword] = createSignal("");

  const mutation = mutations.create({
    mutation: async () => {
      const res = await apiClient.auth.login.$post(
        {
          json: { username: username(), password: password() },
        },
        confirmationRequestOptions(props.redirectTo),
      );
      if (res.status === 409) throw new Error(t().signedOutWhileSigningIn);
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          message?: string;
          code?: string;
          passwordExpired?: boolean;
          ipaUid?: string;
        } | null;
        if (data?.passwordExpired) {
          const params = new URLSearchParams({ "ipa-uid": data.ipaUid ?? username() });
          if (props.redirectTo) params.set("redirectTo", props.redirectTo);
          window.location.href = `/auth/new-password?${params.toString()}`;
          throw new Error(t().passwordExpiredRedirect);
        }
        throw new Error(signInFailure(t(), data?.code) ?? data?.message ?? t().loginFailed({ status: res.status }));
      }
    },
    onSuccess: () => {
      if (!props.forget) cookies.writeCookie("login_method", "ipa");
      cookies.deleteCookie(FREEIPA_APP_SIGN_IN_COOKIE);
      window.location.href = afterSignInHref(props.redirectTo);
    },
  });

  const resetPasswordHref = () => {
    const params = new URLSearchParams();
    if (props.redirectTo) params.set("redirectTo", props.redirectTo);
    return params.size > 0 ? `/auth/password-reset?${params.toString()}` : "/auth/password-reset";
  };

  // the form stands apart and hidden; its fields and buttons name it, so no form box stands in the column
  const formId = createUniqueId();
  return (
    <SignInTask frame={props.frame}>
      <form
        id={formId}
        hidden
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate({});
        }}
      />
      <Show when={props.showBanner}>
        <VisitGap>
          <Notice tone="note" icon="info-circle" inset>
            {t().freeIpaBanner({ appName: props.appName || t().thisApp })}
          </Notice>
        </VisitGap>
      </Show>
      <VisitGap>
        <VisitFields>
          <Field label={t().usernameOrEmail}>
            <Input
              form={formId}
              icon="user"
              value={username()}
              onInput={setUsername}
              placeholder={t().usernamePlaceholder}
              autocomplete={props.forget ? "off" : "username"}
              autocapitalize="off"
              spellcheck={false}
              autofocus={!props.defaultUsername}
            />
          </Field>
          <Field
            label={t().password}
            hint={t().passwordDescription}
            error={mutation.error()?.message}
            action={{ label: t().forgotPassword, href: resetPasswordHref() }}
          >
            <Input
              form={formId}
              icon="lock"
              type="password"
              value={password()}
              onInput={setPassword}
              autocomplete="current-password"
              autofocus={!!props.defaultUsername}
            />
          </Field>
        </VisitFields>
      </VisitGap>
      <VisitAction>
        <Button variant="primary" type="submit" form={formId} busy={mutation.loading()}>
          {t().signIn}
        </Button>
      </VisitAction>
    </SignInTask>
  );
}
