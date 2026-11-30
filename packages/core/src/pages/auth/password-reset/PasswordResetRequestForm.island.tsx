import { apiClient } from "@k2b/cloud/clients/core";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Field, Input, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, Show } from "solid-js";
import { signInAgainHref } from "../../sign-out-others";
import { VisitAction, VisitEmphasis, VisitGap, VisitQuiet, VisitTask } from "../../visitor.port";
import { authMessages } from "../messages";

type PasswordResetRequestFormProps = {
  /** The heading and its sentence before the link is sent. */
  title: string;
  lede: string;
  redirectTo?: string;
};

/** Asks for a reset link by address; then "Schau in dein Postfach" with the address, and the link once more on request. */
export default function PasswordResetRequestForm(props: PasswordResetRequestFormProps) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [email, setEmail] = createSignal("");
  const [sent, setSent] = createSignal(false);

  const mutation = mutations.create({
    mutation: async () => {
      const res = await apiClient.auth["password-reset"].request.$post({
        json: {
          email: email(),
          redirectTo: props.redirectTo,
          acceptedAgb: true,
        },
      });
      const data = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (!res.ok) {
        throw new Error(data?.message ?? t().resetRequestFailed);
      }
      setSent(true);
    },
  });

  // the form stands apart and hidden; its fields and buttons name it, so no form box stands in the column
  const formId = createUniqueId();
  const back = () => (
    <VisitQuiet href={signInAgainHref(props.redirectTo)} back>
      {t().backToSignInLink}
    </VisitQuiet>
  );
  return (
    <Show
      when={!sent()}
      fallback={
        <VisitTask
          title={t().checkInbox}
          lede={<VisitEmphasis text={t().resetSentLede({ address: email().trim() })} part={email().trim()} />}
        >
          <VisitGap>
            <Notice tone="note" icon="mail-check" inset>
              {t().noResetMailHint}
            </Notice>
          </VisitGap>
          <Show when={mutation.error()}>
            {(error) => (
              <VisitGap small>
                <Notice tone="bad" inset>
                  {error().message}
                </Notice>
              </VisitGap>
            )}
          </Show>
          <VisitAction>
            <Button busy={mutation.loading()} onClick={() => mutation.mutate({})}>
              {t().resendResetLink}
            </Button>
          </VisitAction>
          {back()}
        </VisitTask>
      }
    >
      <VisitTask title={props.title} lede={props.lede}>
        <form
          id={formId}
          hidden
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate({});
          }}
        />
        <VisitGap>
          <Field label={t().emailAddress} hint={t().organizationEmailDescription} error={mutation.error()?.message}>
            <Input
              form={formId}
              icon="mail"
              type="email"
              value={email()}
              onInput={setEmail}
              placeholder={t().emailExample}
              autocomplete="email"
              autofocus
            />
          </Field>
        </VisitGap>
        <VisitAction>
          <Button variant="primary" type="submit" form={formId} busy={mutation.loading()}>
            {t().sendResetLink}
          </Button>
        </VisitAction>
        {back()}
      </VisitTask>
    </Show>
  );
}
