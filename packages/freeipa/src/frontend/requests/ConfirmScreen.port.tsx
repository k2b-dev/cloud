import { mutation } from "@k2b/stdlib/solid";
import { Button, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import { requestMessages } from "./messages";
import { RequestMessage } from "./RequestScreen.port";

/**
 * The link from the confirmation email. Opening it confirms nothing: a mail scanner that follows links would use it up.
 * The person confirms with the button; the link works once.
 */
export default function ConfirmScreen(props: { token: string | null; requestHref: string }) {
  const locale = useLocale();
  const t = createMemo(() => requestMessages.resolve([locale()]).t);
  const [state, setState] = createSignal<"ask" | "confirmed" | "gone">(props.token ? "ask" : "gone");
  const confirmation = mutation.create({
    mutation: async (token: string, { abortSignal }) => {
      const response = await apiClient.requests.confirm.$post({ json: { token } }, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        throw new Error(t().confirmFailed);
      });
      // a link the server does not take (too short, closed requests) is gone; a passing failure can be tried again
      if (response.status === 400 || response.status === 404) return false;
      if (!response.ok) throw new Error(t().confirmFailed);
      return (await response.json()).confirmed;
    },
  });
  onCleanup(confirmation.abort);
  const confirm = async (token: string) => {
    if ((await confirmation.mutate(token)) === "success") setState(confirmation.data() ? "confirmed" : "gone");
  };
  return (
    <Switch>
      <Match when={state() === "ask" && props.token}>
        {(token) => (
          <RequestMessage icon="mail" title={t().confirmTitle} text={t().confirmLede}>
            <Button variant="primary" icon="check" mutation={confirmation} failed={false} action={() => void confirm(token())}>
              {t().confirm}
            </Button>
            <Show when={confirmation.error()}>
              {(error) => (
                <p class="fr-msg-error" role="alert">
                  {error().message}
                </p>
              )}
            </Show>
          </RequestMessage>
        )}
      </Match>
      <Match when={state() === "confirmed"}>
        <RequestMessage icon="check" ok title={t().confirmedTitle} text={t().confirmed} />
      </Match>
      <Match when={state() === "gone"}>
        <RequestMessage icon="link-off" title={t().linkGoneTitle} text={t().linkGone}>
          <Button href={props.requestHref}>{t().newRequest}</Button>
        </RequestMessage>
      </Match>
    </Switch>
  );
}
