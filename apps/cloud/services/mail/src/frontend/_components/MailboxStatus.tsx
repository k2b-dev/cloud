import type { DateContext } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Failed, Loading, Notice, useLocale } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import type { MailboxSettingsContext } from "../../settings-context";
import { readApiError } from "./api-response";
import MailOperationalSettings from "./MailOperationalSettings";
import { mailRetry } from "./mail-failure-text";
import { mailSettingsMessages } from "./mail-settings-messages";

export default function MailboxStatus(props: {
  context: MailboxSettingsContext;
  dateConfig: DateContext;
  onReload: () => Promise<void>;
  onWorkspaceChange: () => void;
}) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  // client-only: the status tab opens on demand. Settings already owns the mailbox, bindings and connections.
  const health = query.create({
    enabled: () => !isServer,
    source: () => props.context.mailbox.id,
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].health.$get({ param: { mailboxId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadMailboxHealth));
      return response.json();
    },
  });
  return (
    <Show
      when={health.data()}
      fallback={
        <Show when={health.error()} fallback={<Loading rows={4} />}>
          {(error) => (
            <Failed
              title={messages().mailboxStatusFailedTitle}
              titleLevel={4}
              {...mailRetry(locale(), error().message, messages().failedLoadMailboxHealth)}
              onRetry={() => void health.refresh()}
            />
          )}
        </Show>
      }
    >
      {(current) => (
        <>
          <Show when={health.error()}>
            {(error) => (
              <Notice tone="bad" primary={{ label: messages().retry, onClick: () => void health.refresh() }}>
                {error().message}
              </Notice>
            )}
          </Show>
          <MailOperationalSettings
            mailbox={props.context.mailbox}
            health={current()}
            bindings={props.context.admin!.bindings}
            connections={props.context.admin!.connections}
            dateConfig={props.dateConfig}
            reloading={health.refreshing()}
            onReload={async () => {
              await Promise.all([health.refresh(), props.onReload()]);
            }}
            onWorkspaceChange={props.onWorkspaceChange}
          />
        </>
      )}
    </Show>
  );
}
