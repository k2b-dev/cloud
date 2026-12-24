import { query } from "@k2b/stdlib/solid";
import { Button, Failed, Inline, List, Loading, Notice, Row, Text, useLocale, useSettingsDialog } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import type { Mailbox } from "../../contracts";
import { readApiError } from "./api-response";
import { MailboxDetails, type MailboxDetailsProps } from "./MailboxDetails";
import { registerMailtoHandler } from "./mail-compose-route";
import { mailRetry } from "./mail-failure-text";
import { mailSettingsMessages } from "./mail-settings-messages";
import { mailSidebarMessages } from "./mail-sidebar-messages";

type OverviewSource = Partial<Pick<MailboxDetailsProps, "identities" | "folderCount">> & { mailboxId: string };

export function createMailboxOverview(source: OverviewSource) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  // client-only: the overview mounts on opening settings. A different mailbox has no workspace data here.
  return query.create({
    enabled: () => !isServer,
    source: () => source.mailboxId,
    load: async (_, { abortSignal }) => {
      const client = apiClient.mailboxes[":mailboxId"];
      const params = { param: { mailboxId: source.mailboxId } };
      const options = { init: { signal: abortSignal } };
      const [info, senders, folders] = await Promise.all([
        client.details.$get(params, options),
        source.identities ? undefined : client["sender-identities"].$get(params, options),
        source.folderCount === undefined ? client.folders.$get(params, options) : undefined,
      ]);
      if (!info.ok) throw new Error(await readApiError(info, messages().failedLoadMailbox));
      if (senders && !senders.ok) throw new Error(await readApiError(senders, messages().failedLoadMailbox));
      if (folders && !folders.ok) throw new Error(await readApiError(folders, messages().failedLoadMailbox));
      return {
        details: await info.json(),
        identities: senders ? await senders.json() : (source.identities ?? []),
        folderCount: folders ? (await folders.json()).length : (source.folderCount ?? 0),
      };
    },
  });
}

export function MailboxOverview(
  props: Pick<MailboxDetailsProps, "dateConfig"> & {
    mailbox: Mailbox;
    canAdmin: boolean;
    details: ReturnType<typeof createMailboxOverview>;
  },
) {
  const dialog = useSettingsDialog();
  const details = props.details;
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  return (
    <Show
      when={details.data()}
      fallback={
        <Show when={details.error()} fallback={<Loading rows={4} />}>
          {(error) => (
            <Failed
              title={messages().mailboxFailedTitle}
              titleLevel={4}
              {...mailRetry(locale(), error().message, messages().failedLoadMailbox)}
              onRetry={() => void details.refresh()}
            />
          )}
        </Show>
      }
    >
      {(info) => (
        <>
          <Show when={details.error()}>
            {(error) => (
              <Notice tone="warn" primary={{ label: messages().retry, onClick: () => void details.refresh() }}>
                {error().message}
              </Notice>
            )}
          </Show>
          <MailboxDetails
            mailbox={props.mailbox}
            details={info().details}
            identities={info().identities}
            folderCount={info().folderCount}
            dateConfig={props.dateConfig}
            canAdmin={props.canAdmin}
            manageAccess={() => dialog?.openTab("access")}
            manageLinks={() => dialog?.openTab("links")}
            showStatus={() => dialog?.openTab("status")}
          />
        </>
      )}
    </Show>
  );
}

export function MailBrowserSettings() {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const browser = createMemo(() => mailSidebarMessages.resolve([locale()]).t);
  const [result, setResult] = createSignal<ReturnType<typeof registerMailtoHandler>["kind"]>();
  return (
    <>
      <Text muted>{messages().emailLinksHelp}</Text>
      <List flush>
        <Row icon="at" lines={["einkauf@example.org", messages().emailLinksExample]} />
      </List>
      <Text muted>{messages().emailLinksScope}</Text>
      <Inline>
        <Button variant="primary" icon="browser" onClick={() => setResult(registerMailtoHandler(navigator, location.origin).kind)}>
          {messages().setupInBrowser}
        </Button>
      </Inline>
      <Show when={result()}>
        {(state) => (
          <Notice tone={state() === "requested" ? "note" : "warn"}>
            {state() === "requested"
              ? browser().browserHandlerInstructions
              : state() === "unsupported"
                ? browser().handlerUnsupported
                : browser().emailLinkRegistrationFailed}
          </Notice>
        )}
      </Show>
    </>
  );
}
