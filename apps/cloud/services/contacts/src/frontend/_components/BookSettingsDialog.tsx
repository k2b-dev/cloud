import type { ResourceApiKey } from "@k2b/cloud/access/ui";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { swapPage } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { Dialog, Failed, Loading, openDialog, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "@/api/client";
import type { ContactBook, ContactTag } from "../../service";
import { readErrorMessage } from "./api";
import BookSettingsForm from "./BookSettingsForm";
import { bookMessages } from "./book-messages";

export type BookSettingsContext = {
  book: ContactBook;
  accessEntries: AccessEntry[];
  apiKeys: ResourceApiKey[];
  tags: ContactTag[];
};

type BookSettingsDialogOutcome = { deleted?: boolean };

export type BookSettingsDialogResult = {
  deleted: boolean;
  workspaceChanged: boolean;
};

function BookSettingsDialog(props: {
  bookId: string;
  initialTab?: string;
  protectDraft?: boolean;
  close: (outcome?: BookSettingsDialogOutcome) => void;
  onWorkspaceChange: () => void;
}) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  // client-only: this panel mounts when the user opens settings or visits its tab.
  const settings = query.create<string, BookSettingsContext>({
    enabled: () => !isServer,
    source: () => props.bookId,
    load: async (bookId, context) => {
      const response = await apiClient.books[":bookId"]["settings-context"].$get(
        { param: { bookId } },
        { init: { signal: context.abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().loadSettingsFailed));
      return response.json();
    },
  });

  return (
    <Show
      when={settings.data()}
      fallback={
        <Dialog
          open
          title={t().settingsTitle}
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
      {(context) => (
        <BookSettingsForm
          context={context}
          initialTab={props.initialTab}
          protectDraft={props.protectDraft}
          onWorkspaceChange={props.onWorkspaceChange}
          onReconcile={() => settings.invalidate()}
          onClose={() => props.close()}
          onDeleted={() => props.close({ deleted: true })}
        />
      )}
    </Show>
  );
}

export const openBookSettingsDialog = async (params: {
  bookId: string;
  initialTab?: string;
  protectDraft?: boolean;
  local?: boolean;
}): Promise<BookSettingsDialogResult> => {
  let workspaceChanged = false;
  const outcome = await openDialog<BookSettingsDialogOutcome | undefined>((close) => (
    <BookSettingsDialog
      {...params}
      close={close}
      onWorkspaceChange={() => {
        workspaceChanged = true;
      }}
    />
  ));
  const deleted = outcome?.deleted === true;
  if (deleted && !params.local) void swapPage("/app/contacts");
  return { deleted, workspaceChanged };
};
