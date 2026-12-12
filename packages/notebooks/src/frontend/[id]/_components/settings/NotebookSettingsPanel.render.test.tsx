import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { renderToString } from "solid-js/web";
import type { Notebook } from "../sidebar/types";
import "../detail/ssr-test-plugin";

const { NotebookSettingsBody } = await import("./NotebookSettingsPanel.tsx");
const { DefaultPresentationSection, FeaturesSection } = await import("./FeaturesSection.tsx");
const { NoteDeleteAndLockSection } = await import("./AccessSection.tsx");
const { TemplatesSection } = await import("./TemplatesSection.tsx");

const notebook: Notebook = {
  id: "notes1",
  name: "Research",
  description: "Shared research notes",
  icon: "ti ti-flask",
  homepageNoteId: null,
  defaultPresentationMode: "write",
  noteDeletePermission: "write",
  defaultNoteTitleTemplate: "{{ date }}",
  createdBy: "user-id",
  createdAt: "2026-08-10T10:00:00.000Z",
  updatedAt: "2026-08-10T10:00:00.000Z",
};

const renderSettings = (isAdmin: boolean) =>
  renderToString(() => (
    <NotebookSettingsBody
      notebook={notebook}
      isAdmin={isAdmin}
      canWrite={isAdmin}
      dateConfig={{ locale: "en", timeZone: "Europe/Berlin" }}
      host={() => document.documentElement}
      close={() => undefined}
    />
  ));

describe("Notebook settings", () => {
  test("view preferences no longer offer executable scripting", () => {
    const html = renderToString(() => (
      <FeaturesSection notebook={notebook} isAdmin onNotebookChange={() => undefined} host={() => document.documentElement} />
    ));
    expect(html).toContain("Default view");
    expect(html).not.toContain("Enable script blocks");
    expect(html).not.toContain("Enable scripting");
  });
  test("no longer offers a choice of sidebar layout", () => {
    const html = renderToString(() => (
      <FeaturesSection notebook={notebook} isAdmin onNotebookChange={() => undefined} host={() => document.documentElement} />
    ));
    expect(html).not.toContain("Sidebar mode");
    expect(html).not.toContain("Navigator");
    expect(html).not.toContain('role="radiogroup"');
  });
  test("offers the personal Tab key preference, off by default, with the keyboard escape", () => {
    const html = renderToString(() => (
      <FeaturesSection notebook={notebook} isAdmin={false} onNotebookChange={() => undefined} host={() => document.documentElement} />
    ));
    expect(html).toContain("Only for you");
    // "Full width" stands from the first render; the browser says from the app host when it applies (FeaturesSection.behavior.test.tsx).
    expect(html).toContain("Full width");
    expect(html).toContain('role="switch"');
    expect(html).toContain("Tab moves focus instead of indenting");
    expect(html).toContain("Press Esc, then Tab to leave the editor.");
    expect(html).not.toMatch(/role="switch"[^>]*checked/);

    const german = renderToString(() => (
      <LocaleProvider locale="de">
        <FeaturesSection notebook={notebook} isAdmin={false} onNotebookChange={() => undefined} host={() => document.documentElement} />
      </LocaleProvider>
    ));
    expect(german).toContain("Tab-Taste bewegt den Fokus statt einzurücken");
    expect(german).toContain("Mit Esc und dann Tab verlässt du den Editor.");
  });

  test("uses the shared selector and explains the reader-only Book restriction", () => {
    const html = renderToString(() => <DefaultPresentationSection notebook={notebook} isAdmin onNotebookChange={() => undefined} />);
    expect(html).toContain("Default view");
    expect(html).not.toContain("Saved in this browser");
    expect(html).toContain("Readers always use Book");
    expect(html).toContain('role="combobox"');
    expect(html).toContain("Write");
    expect(html).not.toContain("disabled");
  });

  test("lets admins choose who can delete and lock notes with the shared selector, in English and German", () => {
    const html = renderToString(() => (
      <NoteDeleteAndLockSection notebook={{ ...notebook, noteDeletePermission: "admin" }} onNotebookChange={() => undefined} />
    ));
    expect(html).toContain("Deleting and locking notes");
    expect(html).toContain('aria-label="Who can delete and lock notes"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain("Admins only");
    expect(html).not.toContain("disabled");

    const german = renderToString(() => (
      <LocaleProvider locale="de">
        <NoteDeleteAndLockSection notebook={notebook} onNotebookChange={() => undefined} />
      </LocaleProvider>
    ));
    expect(german).toContain("Notizen löschen und sperren");
    expect(german).toContain("Wer darf Notizen löschen und sperren");
    expect(german).toContain("Alle mit Schreibrechten");
  });

  test("disables the shared default view setting for non-admins", () => {
    const html = renderToString(() => (
      <DefaultPresentationSection
        notebook={{ ...notebook, defaultPresentationMode: "book" }}
        isAdmin={false}
        onNotebookChange={() => undefined}
      />
    ));
    expect(html).toContain("Default view");
    expect(html).not.toContain("Saved in this browser");
    expect(html).toContain("disabled");
    expect(html).toContain("Book");
  });

  test("the templates tab says it is loading until the list arrives, in English and German", () => {
    const html = renderToString(() => <TemplatesSection notebook={notebook} canWrite />);
    expect(html).toContain('data-k2-part="Loading"');
    const german = renderToString(() => (
      <LocaleProvider locale="de">
        <TemplatesSection notebook={notebook} canWrite={false} />
      </LocaleProvider>
    ));
    expect(german).toContain('data-k2-part="Loading"');
  });

  test("renders grouped admin navigation and the shared save footer", () => {
    const html = renderSettings(true);

    expect(html).toContain('aria-label="Notebook settings sections"');
    expect(html).toContain("Notebook");
    expect(html).toContain("Sharing");
    expect(html).toContain("Data");
    expect(html).toContain("Lifecycle");
    expect(html).toContain("View &amp; behavior");
    expect(html).toContain("Templates");
    expect(html).toContain("Access");
    expect(html).toContain("API keys");
    expect(html).toContain("Export &amp; snapshots");
    expect(html).toContain("Danger zone");
    expect(html).toContain('class="k2b-settings-group"');
    expect(html).toContain('class="k2b-settings__footer"');
    expect(html).toContain("No unsaved changes");
  });

  test("keeps read-only settings focused on visible notebook preferences", () => {
    const html = renderSettings(false);

    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html).toContain("General");
    expect(html).toContain("View &amp; behavior");
    // Everyone who reads the notebook sees its templates; writing decides who changes them.
    expect(html).toContain("Templates");
    expect(html).not.toContain("Sharing");
    expect(html).not.toContain("Export &amp; snapshots");
    expect(html).not.toContain("Danger zone");
    expect(html).not.toContain('class="k2b-settings__footer"');
  });
});
