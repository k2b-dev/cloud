import { LocaleProvider } from "@k2b/ui";
import { Button } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { openNotebooksAppSettings } from "./AdminNotebooksAppSettings";

/** The settings of the Notebooks administration, opened as its head's button does; the test serves the settings API. */
declare global {
  interface Window {
    mountSettings: (locale: string) => void;
  }
}

window.mountSettings = (locale) => {
  const host = document.getElementById("root");
  if (!host) throw new Error("Missing harness root");
  document.documentElement.lang = locale;
  render(
    () => (
      <LocaleProvider locale={locale}>
        <Button icon="settings" onClick={() => void openNotebooksAppSettings()}>
          {locale === "de" ? "Einstellungen" : "Settings"}
        </Button>
      </LocaleProvider>
    ),
    host,
  );
};

import { openNotebookSettingsDialog } from "../[id]/_components/settings/NotebookSettingsPanel";

const notebook = {
  id: "Book01",
  name: "Research",
  description: "",
  icon: "ti ti-flask",
  homepageNoteId: null,
  defaultPresentationMode: "write" as const,
  noteDeletePermission: "write" as const,
  defaultNoteTitleTemplate: "{{ date }}",
  createdBy: "user01",
  createdAt: "2026-08-10T10:00:00.000Z",
  updatedAt: "2026-08-10T10:00:00.000Z",
};
declare global {
  interface Window {
    openBookSettings: (tab: string) => void;
  }
}
window.openBookSettings = (initialTab) => {
  void openNotebookSettingsDialog({
    notebook,
    isAdmin: true,
    canWrite: true,
    dateConfig: { locale: "en", timeZone: "UTC" },
    initialTab,
    host: () => document.documentElement,
  });
};
