import { apiClient } from "@k2b/cloud/clients/core";
import { cookies } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button } from "@k2b/ui/v2";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { createEffect } from "solid-js";
import { afterSignInHref, confirmationRequestOptions } from "./login-redirect";
import { authMessages } from "./messages";

/**
 * The passkey as another way in under a sign-in form: one button that asks the browser for a passkey and signs in with
 * it. While the browser asks, the button turns and says it waits; `onWaiting` lets the task say so too.
 */
export function PasskeyButton(props: {
  redirectTo?: string;
  /** A shared workstation: the page does not remember the method. */
  forget?: boolean;
  /** Called with true while the browser asks for the passkey, and with false after. */
  onWaiting?: (waiting: boolean) => void;
  /** Called with why the passkey did not sign in, and with undefined when it tries again. */
  onFailure?: (message: string | undefined) => void;
}) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const mutation = mutations.create({
    mutation: async () => {
      if (!browserSupportsWebAuthn()) throw new Error(t().passkeysUnsupported);

      const optionsRes = await apiClient.auth.passkeys.authentication.start.$post();
      const options = await optionsRes.json();
      if (!optionsRes.ok) throw new Error((options as { message?: string }).message ?? t().passkeyStartFailed);

      const response = await startAuthentication({
        optionsJSON: options as never,
      });
      const verifyRes = await apiClient.auth.passkeys.authentication.verify.$post(
        {
          json: { response },
        },
        confirmationRequestOptions(props.redirectTo),
      );
      if (!verifyRes.ok) {
        const data = (await verifyRes.json().catch(() => null)) as {
          message?: string;
        } | null;
        throw new Error(data?.message ?? t().passkeyLoginFailed);
      }
    },
    onSuccess: () => {
      if (!props.forget) cookies.writeCookie("login_method", "passkey");
      window.location.href = afterSignInHref(props.redirectTo);
    },
  });

  createEffect(() => props.onWaiting?.(mutation.loading()));
  createEffect(() => props.onFailure?.(mutation.error()?.message));
  return (
    <Button icon="key" busy={mutation.loading()} onClick={() => mutation.mutate({})}>
      {mutation.loading() ? t().waitingForPasskey : t().withPasskey}
    </Button>
  );
}
