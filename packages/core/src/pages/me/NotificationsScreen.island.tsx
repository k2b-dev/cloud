import type { NotificationQuietSettings, UserNotificationPreferencesResponse } from "@k2b/cloud/contracts";
import type { DateContext } from "@k2b/stdlib";
import { Button, Pane, usePhone } from "@k2b/ui/v2";
import { createSignal, onMount, Show } from "solid-js";
import AccountWorkspace, { useAccountMessages } from "./AccountWorkspace";
import type { AccountUserView } from "./account-view";
import NotificationPreferencesSections, { type NotificationAppMeta } from "./NotificationPreferencesSections";
import { useNotificationMessages } from "./notification-messages";
import QuietTimeSection from "./QuietTimeSection";

export default function NotificationsScreen(props: {
  user: AccountUserView;
  preferences: UserNotificationPreferencesResponse;
  apps: NotificationAppMeta[];
  path: string;
  quiet: NotificationQuietSettings;
  dateConfig: DateContext;
}) {
  const t = useAccountMessages();
  const labels = useNotificationMessages();
  const phone = usePhone();
  const [mounted, setMounted] = createSignal(false);
  const [shortcut, setShortcut] = createSignal(false);
  onMount(() => setMounted(true));
  return (
    <AccountWorkspace
      user={props.user}
      place="notifications"
      actions={
        <Show when={mounted() && phone()}>
          <Button variant="ghost" icon="bell-pause" label={labels().pauseAndHours} onClick={() => setShortcut(true)} />
        </Show>
      }
    >
      <Pane label={t().notifications}>
        <Pane.Split>
          <NotificationPreferencesSections initial={props.preferences} apps={props.apps} path={props.path} />
          <QuietTimeSection initial={props.quiet} dateConfig={props.dateConfig} shortcut={shortcut()} onShortcutChange={setShortcut} />
        </Pane.Split>
      </Pane>
    </AccountWorkspace>
  );
}
