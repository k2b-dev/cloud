import { type BrowserNotificationState, browserNotificationClient } from "@k2b/cloud/browser/notifications";
import { mutation } from "@k2b/stdlib/solid";
import { Check, Notice, useToast } from "@k2b/ui/v2";
import { createSignal, onMount, Show } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";
import { useNotificationMessages } from "./notification-messages";
import { NotificationRow } from "./notifications.port";

/** This switch controls this browser only. The topic switches are independent of local push permission. */
export default function BrowserNotificationsSection() {
  const t = useAccountMessages();
  const labels = useNotificationMessages();
  const toast = useToast();
  const [state, setState] = createSignal<BrowserNotificationState>();
  const check = async () => {
    try {
      setState(await browserNotificationClient.state());
    } catch {
      setState({ supported: false, permission: "default", enabled: false, reason: t().notificationCheckFailed });
    }
  };
  // client-only: only this browser can inspect its permission and subscription.
  onMount(check);

  const change = mutation.create({
    mutation: async (enabled: boolean) => {
      try {
        return await (enabled ? browserNotificationClient.enable() : browserNotificationClient.disable());
      } catch {
        // Unsubscribing locally can succeed even when deregistering the endpoint failed.
        await check();
        throw new Error(enabled ? t().browserEnableFailed : t().browserDisableFailed);
      }
    },
    onSuccess: (next) => {
      setState(next);
      if (next.enabled) toast(t().browserNotificationsEnabled, { status: "ok" });
      else if (next.permission === "granted") toast(t().browserNotificationsDisabled, { status: "ok" });
    },
  });
  const blocked = () => state()?.supported && state()?.permission === "denied";
  const status = () => {
    if (change.loading()) return state()?.enabled ? t().disabling : t().enabling;
    if (!state()) return t().browserNotifications;
    if (!state()?.supported) return t().unavailable;
    if (blocked()) return t().blocked;
    return state()?.enabled ? labels().enabled : labels().enableHint;
  };
  const hint = () => {
    const current = state();
    if (!current) return;
    if (current.homeScreenRequired) return t().iosHomeScreenRequired;
    if (!current.supported) return current.reason === t().notificationCheckFailed ? t().notificationCheckFailed : t().browserUnsupported;
    if (blocked()) return t().browserPermissionBlocked;
    if (!current.enabled) return labels().inactive;
  };
  return (
    <>
      <NotificationRow icon="browser" title={t().allowNotifications} description={status()}>
        <Check
          switch
          labelHidden
          label={t().allowNotifications}
          checked={state()?.enabled === true}
          disabled={!state()?.supported || blocked() || change.loading()}
          onChange={(enabled) => void change.mutate(enabled)}
        />
      </NotificationRow>
      <Show
        when={change.error()}
        fallback={
          <Show when={hint()}>
            {(text) => (
              <Notice tone="note" icon="info-circle">
                {text()}
              </Notice>
            )}
          </Show>
        }
      >
        {(error) => <Notice tone="bad">{error().message}</Notice>}
      </Show>
    </>
  );
}
