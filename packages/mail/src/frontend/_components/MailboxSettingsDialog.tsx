import { query } from "@k2b/stdlib/solid";
import { IconButton, prompts, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { MailContactDirectory } from "../../contact-directory-settings";
import type { MailboxSettingsContext } from "../../settings-context";
import { readApiError } from "./api-response";
import MailboxSettings from "./MailboxSettings";
import { MailContactDirectoryProvider } from "./mail-contact-directory-context";
import { mailSettingsMessages } from "./mail-settings-messages";
import { MailSettingsLoad, MailSettingsRetry } from "./v2/MailSettingsStates";

const settingsDialogFrameClass = "dialog-fixed-frame flex min-h-0 flex-col overflow-hidden";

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
  const settings = query.create<string, MailboxSettingsContext>({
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
        <div
          class={`k2-ui paper relative ${settingsDialogFrameClass} rounded-[var(--ui-radius-frame)] [box-shadow:var(--ui-shadow-float)]`}
        >
          <IconButton type="button" class="absolute right-4 top-4 z-10" label={messages().closeSettings} onClick={() => props.close()}>
            <i class="ti ti-x" aria-hidden="true" />
          </IconButton>
          <MailSettingsLoad loading={settings.loading()} onRetry={() => void settings.refresh()} />
        </div>
      }
    >
      {(current) => (
        <div class={settingsDialogFrameClass}>
          <Show when={settings.error()}>
            {(error) => (
              <div class="k2-ui">
                <MailSettingsRetry error={error().message} onRetry={() => void settings.refresh()} />
              </div>
            )}
          </Show>
          <MailboxSettings
            context={current()}
            initialTab={props.initialTab}
            currentUserEmail={props.currentUserEmail}
            reloading={settings.refreshing() || Boolean(settings.error())}
            onReload={settings.refresh}
            onContextChange={(update) => setContext(update(current()))}
            onWorkspaceChange={props.onWorkspaceChange}
            onClose={() => props.close()}
            onDeleted={() => props.close({ deleted: true })}
          />
        </div>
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
  const outcome = await prompts.dialog<MailboxSettingsDialogOutcome>(
    (close) => (
      <MailContactDirectoryProvider value={contactDirectory}>
        <MailboxSettingsDialog
          {...params}
          close={close}
          onWorkspaceChange={() => {
            workspaceChanged = true;
          }}
        />
      </MailContactDirectoryProvider>
    ),
    { surface: "bare", header: false, size: "large", cancelBehavior: "ignore" },
  );
  return { deleted: outcome?.deleted === true, workspaceChanged };
};
