import { useLocale } from "@k2b/ui";
import { Disclosure, Failed, Loading, Notice, Text } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { mailSettingsMessages } from "../mail-settings-messages";

export function MailSettingsLoad(props: { loading: boolean; onRetry: () => void }) {
  const locale = useLocale();
  return (
    <Show when={!props.loading} fallback={<Loading lines={2} />}>
      <Failed text={mailSettingsMessages.resolve([locale()]).t.couldNotLoadMailboxSettings} onRetry={props.onRetry} />
    </Show>
  );
}

/** Retain already loaded settings, links and deleted mailboxes while retrying the failed read. */
export function MailSettingsRetry(props: { error: string; onRetry: () => void }) {
  const locale = useLocale();
  return (
    <Notice tone="bad" actions={[{ label: mailSettingsMessages.resolve([locale()]).t.retry, onClick: props.onRetry }]}>
      {props.error}
    </Notice>
  );
}

export function MailSpecialFolders(props: { children: JSX.Element }) {
  const locale = useLocale();
  const t = () => mailSettingsMessages.resolve([locale()]).t;
  return (
    <Disclosure title={t().specialFolderMappings}>
      <Text muted>{t().specialFolderMappingsDescription}</Text>
      {props.children}
    </Disclosure>
  );
}
