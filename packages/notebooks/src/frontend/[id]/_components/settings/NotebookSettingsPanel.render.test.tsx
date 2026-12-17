import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createSettings } from "@k2b/ui/v2";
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
      <FeaturesSection
        settings={createSettings()}
        notebook={notebook}
        isAdmin
        onNotebookChange={() => undefined}
        host={() => document.documentElement}
      />
    ));
    expect(html).toContain("Default view");
    expect(html).not.toContain("Enable script blocks");
    expect(html).not.toContain("Enable scripting");
  });
  test("no longer offers a choice of sidebar layout", () => {
    const html = renderToString(() => (
      <FeaturesSection
        settings={createSettings()}
        notebook={notebook}
        isAdmin
        onNotebookChange={() => undefined}
        host={() => document.documentElement}
      />
    ));
    expect(html).not.toContain("Sidebar mode");
    expect(html).not.toContain("Navigator");
    expect(html).not.toContain('role="radiogroup"');
  });
  test("offers the personal Tab key preference, off by default, with the keyboard escape", () => {
    const html = renderToString(() => (
      <FeaturesSection
        settings={createSettings()}
        notebook={notebook}
        isAdmin={false}
        onNotebookChange={() => undefined}
        host={() => document.documentElement}
      />
    ));
    expect(html).toContain("Only for you");
    // "Full width" stands from the first render; the browser says from the app host when it applies (FeaturesSection.behavior.test.tsx).
    expect(html).toContain("Full width");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("Tab moves focus instead of indenting");
    expect(html).toContain("Press Esc, then Tab to leave the editor.");
    expect(html).not.toMatch(/type="checkbox"[^>]*checked/);

    const german = renderToString(() => (
      <LocaleProvider locale="de">
        <FeaturesSection
          settings={createSettings()}
          notebook={notebook}
          isAdmin={false}
          onNotebookChange={() => undefined}
          host={() => document.documentElement}
        />
      </LocaleProvider>
    ));
    expect(german).toContain("Tab-Taste bewegt den Fokus statt einzurücken");
    expect(german).toContain("Mit Esc und dann Tab verlässt du den Editor.");
  });

  test("uses the shared selector and explains the reader-only Book restriction", () => {
    const html = renderToString(() => (
      <DefaultPresentationSection settings={createSettings()} notebook={notebook} isAdmin onNotebookChange={() => undefined} />
    ));
    expect(html).toContain('name="presentation"');
    expect(html).toContain("Readers always use Book");
    expect(html).toContain('role="combobox"');
    expect(html).toContain("Write");
    expect(html).not.toContain("disabled");
  });

  test("lets admins choose who can delete and lock notes with the shared selector, in English and German", () => {
    const html = renderToString(() => (
      <NoteDeleteAndLockSection
        settings={createSettings()}
        notebook={{ ...notebook, noteDeletePermission: "admin" }}
        onNotebookChange={() => undefined}
      />
    ));
    expect(html).toContain("Deleting and locking notes");
    expect(html).toContain("Who can delete and lock notes");
    expect(html).toContain('role="combobox"');
    expect(html).toContain("Admins only");
    expect(html).not.toContain("disabled");

    const german = renderToString(() => (
      <LocaleProvider locale="de">
        <NoteDeleteAndLockSection settings={createSettings()} notebook={notebook} onNotebookChange={() => undefined} />
      </LocaleProvider>
    ));
    expect(german).toContain("Notizen löschen und sperren");
    expect(german).toContain("Wer darf Notizen löschen und sperren");
    expect(german).toContain("Alle mit Schreibrechten");
  });

  test("disables the shared default view setting for non-admins", () => {
    const html = renderToString(() => (
      <DefaultPresentationSection
        settings={createSettings()}
        notebook={{ ...notebook, defaultPresentationMode: "book" }}
        isAdmin={false}
        onNotebookChange={() => undefined}
      />
    ));
    expect(html).toContain('name="presentation"');
    expect(html).toContain("disabled");
    expect(html).toContain("Book");
  });

  test("the templates tab says it is loading until the list arrives, in English and German", () => {
    const html = renderToString(() => <TemplatesSection settings={createSettings()} notebook={notebook} canWrite />);
    expect(html).toContain("Loading templates…");
    const german = renderToString(() => (
      <LocaleProvider locale="de">
        <TemplatesSection settings={createSettings()} notebook={notebook} canWrite={false} />
      </LocaleProvider>
    ));
    expect(german).toContain("Vorlagen werden geladen …");
  });

  test("renders grouped admin navigation and the shared save footer", () => {
    const html = renderSettings(true);

    expect(html).toContain('aria-label="Notebook settings sections"');
    expect(html).toContain("Notebook");
    expect(html).toContain("Sharing");
    expect(html).toContain("Data");
    expect(html).not.toContain("Lifecycle");
    expect(html).toContain(">View</button>");
    expect(html).toContain("Templates");
    expect(html).toContain("Access");
    expect(html).toContain("API keys");
    expect(html).toContain("Export &amp; snapshots");
    expect(html).toContain(">Delete</button>");
    expect(html).toContain('data-k2-part="Section"');
    expect(html).toContain('class="k2-settings-actions"');
    expect(html).not.toContain("Discard");
  });

  test("keeps read-only settings focused on visible notebook preferences", () => {
    const html = renderSettings(false);

    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html).toContain("General");
    expect(html).toContain(">View</button>");
    // Everyone who reads the notebook sees its templates; writing decides who changes them.
    expect(html).toContain("Templates");
    expect(html).not.toContain("Sharing");
    expect(html).not.toContain("Export &amp; snapshots");
    expect(html).not.toContain(">Delete</button>");
    expect(html).not.toContain("Discard");
  });
});
