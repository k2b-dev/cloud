import { query } from "@k2b/stdlib/solid";
import { Dialog, Failed, Loading, openDialog, useLocale } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import type { MailContactDirectory } from "../../contact-directory-settings";
import type { MailboxSettingsContext } from "../../settings-context";
import { readApiError } from "./api-response";
import MailboxSettings from "./MailboxSettings";
import { MailContactDirectoryProvider } from "./mail-contact-directory-context";
import { mailSettingsMessages } from "./mail-settings-messages";

type MailboxSettingsDialogOutcome = { deleted?: boolean };

type MailboxSettingsDialogResult = {
  deleted: boolean;
  workspaceChanged: boolean;
};

type MailboxSettingsDialogProps = {
  mailboxId: string;
  currentUserEmail: string | null;
  initialTab?: string;
  close: (outcome?: MailboxSettingsDialogOutcome) => void;
  onWorkspaceChange: () => void;
};

function MailboxSettingsDialog(props: MailboxSettingsDialogProps) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const [context, setContext] = createSignal<MailboxSettingsContext | null>(null);
  // client-only: this panel mounts when the user opens settings or visits its tab.
  const settings = query.create<string, MailboxSettingsContext>({
    enabled: () => !isServer,
    source: () => props.mailboxId,
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["settings-context"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadMailboxSettings));
      const loaded = await response.json();
      if (!loaded) throw new Error(messages().missingMailboxSettings);
      return loaded;
    },
  });

  createEffect(() => {
    const current = settings.data();
    if (current) setContext(current);
  });
  const currentContext = () => context() ?? settings.data();

  return (
    <Show
      when={currentContext()}
      fallback={
        <Dialog
          open
          title={messages().mailboxSettings}
          onOpenChange={(open) => {
            if (!open) props.close();
          }}
          foot={null}
        >
          <Show when={settings.error()} fallback={<Loading rows={4} />}>
            {(error) => <Failed text={error().message} onRetry={() => void settings.refresh()} />}
          </Show>
        </Dialog>
      }
    >
      {(current) => (
        <MailboxSettings
          context={current()}
          initialTab={props.initialTab}
          currentUserEmail={props.currentUserEmail}
          reloading={settings.refreshing()}
          reloadError={settings.error()?.message}
          onReload={settings.refresh}
          onContextChange={(update) => setContext(update(current()))}
          onWorkspaceChange={props.onWorkspaceChange}
          onClose={() => props.close()}
          onDeleted={() => props.close({ deleted: true })}
        />
      )}
    </Show>
  );
}

export const openMailboxSettingsDialog = async ({
  contactDirectory,
  ...params
}: {
  mailboxId: string;
  currentUserEmail: string | null;
  /** Dialogs render outside the island tree, so the caller hands over its resolved directory. */
  contactDirectory: MailContactDirectory;
  initialTab?: string;
}): Promise<MailboxSettingsDialogResult> => {
  let workspaceChanged = false;
  const outcome = await openDialog<MailboxSettingsDialogOutcome | undefined>((close) => (
    <MailContactDirectoryProvider value={contactDirectory}>
      <MailboxSettingsDialog
        {...params}
        close={close}
        onWorkspaceChange={() => {
          workspaceChanged = true;
        }}
      />
    </MailContactDirectoryProvider>
  ));
  return { deleted: outcome?.deleted === true, workspaceChanged };
};
