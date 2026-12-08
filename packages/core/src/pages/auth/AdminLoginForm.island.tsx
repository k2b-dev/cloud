import { apiClient } from "@k2b/cloud/clients/core";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Check, Field, Input, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, Show } from "solid-js";
import { signInAgainHref } from "../sign-out-others";
import { VisitAction, VisitGap, VisitQuiet } from "../visitor.port";
import { afterSignInHref, confirmationRequestOptions } from "./login-redirect";
import { authMessages } from "./messages";
import { type SignInFrame, SignInTask } from "./SignInTask.port";

/** Sign-in with the emergency admin token of the installation, also to win back a disabled Login. */
export default function AdminLoginForm(props: { frame: SignInFrame; redirectTo?: string; requiresRecovery?: boolean }) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [token, setToken] = createSignal("");
  const [requiresRecovery, setRequiresRecovery] = createSignal(!!props.requiresRecovery);
  const [restoreLocalLogin, setRestoreLocalLogin] = createSignal(false);

  const mutation = mutations.create({
    mutation: async () => {
      const res = await apiClient.auth["admin-login"].$post(
        {
          json: { token: token(), restoreLocalLogin: restoreLocalLogin() },
        },
        confirmationRequestOptions(props.redirectTo),
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string; code?: string } | null;
        if (data?.code === "CATEGORY_RECOVERY_REQUIRED") setRequiresRecovery(true);
        throw new Error(data?.message ?? t().loginFailed({ status: res.status }));
      }
    },
    onSuccess: () => {
      window.location.href = afterSignInHref(props.redirectTo);
    },
  });

  // the form stands apart and hidden; its fields and buttons name it, so no form box stands in the column
  const formId = createUniqueId();
  return (
    <SignInTask frame={props.frame} alone>
      <form
        id={formId}
        hidden
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate({});
        }}
      />
      <VisitGap>
        <Field label={t().token} hint={t().adminTokenHint} error={mutation.error()?.message}>
          <Input
            form={formId}
            icon="shield"
            type="password"
            value={token()}
            onInput={setToken}
            autocomplete="off"
            spellcheck={false}
            autofocus
          />
        </Field>
      </VisitGap>
      <Show when={requiresRecovery()}>
        <VisitGap>
          <Notice tone="warn" title={t().restoreLoginTitle} inset>
            <Check label={t().restoreLoginConfirmation} checked={restoreLocalLogin()} onChange={setRestoreLocalLogin} />
          </Notice>
        </VisitGap>
      </Show>
      <VisitAction>
        <Button
          variant="primary"
          type="submit"
          form={formId}
          icon="shield"
          disabled={requiresRecovery() && !restoreLocalLogin()}
          busy={mutation.loading()}
        >
          {t().signIn}
        </Button>
      </VisitAction>
      <VisitQuiet href={signInAgainHref(props.redirectTo)} back>
        {t().backToSignInLink}
      </VisitQuiet>
    </SignInTask>
  );
}
