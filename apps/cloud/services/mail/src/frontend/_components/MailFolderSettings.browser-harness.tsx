import { LocaleProvider } from "@k2b/ui";
import { createSettings, SettingsDialog } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { render } from "solid-js/web";
import { DEFAULT_MAIL_CONTACT_DIRECTORY } from "../../contact-directory-settings";
import type { MailAdminFolderView } from "../../service/folders";
import { openMailboxSettingsDialog } from "./MailboxSettingsDialog";
import MailFolderSettings from "./MailFolderSettings";
import { mailSettingsMessages } from "./mail-settings-messages";

export type FolderSettingsHarnessOptions = {
  locale: "en" | "de";
  folders: MailAdminFolderView[];
  /** The reload after a change waits for `finishReload`; Mail's settings mark the folders as reloading meanwhile. */
  holdReload?: boolean;
};

declare global {
  interface Window {
    openMailboxSettings: (id: string) => void;
    mountFolderSettings: (options: FolderSettingsHarnessOptions) => void;
    finishReload?: () => void;
  }
}

window.mountFolderSettings = (options) => {
  const host = document.getElementById("root");
  if (!host) throw new Error("Missing harness root");
  const messages = mailSettingsMessages.resolve([options.locale]).t;
  // Like Mail's settings: the change shows at once, and the reload brings the server's view of the tree.
  const [state, setState] = createStore({ folders: options.folders });
  const [reloading, setReloading] = createSignal(false);
  render(
    () => (
      <LocaleProvider locale={options.locale}>
        <SettingsDialog
          settings={createSettings()}
          title={messages.mailboxSettings}
          onClose={() => {}}
          tabs={[
            {
              id: "folders",
              label: messages.folders,
              icon: "folders",
              content: () => (
                <MailFolderSettings
                  mailboxId="Box001"
                  folders={state.folders}
                  reloading={reloading()}
                  onReload={async () => {
                    setReloading(true);
                    if (options.holdReload) await new Promise<void>((done) => (window.finishReload = done));
                    setReloading(false);
                  }}
                  onWorkspaceChange={() => {}}
                  onFolderVisibilityChange={(folderId, display) =>
                    setState("folders", (folder) => folder.id === folderId, "display", display)
                  }
                  onFolderRoleChange={async () => {}}
                  folderRolePending={false}
                />
              ),
            },
          ]}
        />
      </LocaleProvider>
    ),
    host,
  );
};

window.openMailboxSettings = (mailboxId) => {
  void openMailboxSettingsDialog({ mailboxId, currentUserEmail: "mia@example.test", contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY });
};
