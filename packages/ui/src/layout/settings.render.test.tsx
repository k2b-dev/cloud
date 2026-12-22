import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-settings-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const {
  readSettingsError,
  SaveStatus,
  sameSettingValue,
  SettingsCollection,
  SettingsField,
  SettingsGroup,
  SettingsPage,
  SettingsPanelFooter,
  SettingsSaveBar,
  SettingsSection,
  TextInput,
} = await import("../index");

describe("@k2b/ui complete settings surfaces", () => {
  test("renders a flat full-page settings shell", () => {
    const html = renderToString(() =>
      createComponent(SettingsPage, {
        title: "AI providers",
        subtitle: "Models and credentials",
        icon: "ti ti-sparkles",
        actions: "toolbar",
        footer: "save controls",
        scrollPreserveKey: "providers",
        children: "provider cards",
      }),
    );

    expect(html).toContain('class="k2b-settings-page"');
    expect(html).toContain("<h1>AI providers</h1>");
    expect(html).toContain("Models and credentials");
    expect(html).toContain('data-scroll-preserve="providers"');
    expect(html).toContain("provider cards");
    expect(html).toContain("save controls");
    expect(html).not.toContain("k2b-panel-dialog");
  });

  test("separates full-page settings sections from dialog sections", () => {
    const html = renderToString(() =>
      createComponent(SettingsSection, {
        title: "Identity",
        subtitle: "Workspace name and URL",
        icon: "ti ti-id",
        actions: "section action",
        children: "settings fields",
      }),
    );

    expect(html).toContain('class="k2b-settings-section"');
    expect(html).toContain(">Identity</h2>");
    expect(html).toMatch(/aria-labelledby="k2b-settings-section-[^"]+"/);
    expect(html).toContain("Workspace name and URL");
    expect(html).toContain("section action");
    expect(html).not.toContain("k2b-panel-dialog");
  });

  test("composes flat settings groups and entity collections through named slots", () => {
    const group = renderToString(() =>
      createComponent(SettingsGroup, {
        title: "Reading",
        description: "Message display defaults",
        children: [
          createComponent(SettingsGroup.Action, { children: "Reset reading" }),
          createComponent(SettingsField, {
            label: "Message format",
            description: "Choose the preferred representation",
            error: undefined,
            children: "format control",
          }),
        ],
      }),
    );
    const collection = renderToString(() =>
      createComponent(SettingsCollection, {
        title: "Saved views",
        description: "Reusable filters",
        empty: "No saved views yet",
        children: [
          createComponent(SettingsCollection.Action, { children: "New view" }),
          createComponent(SettingsCollection.Item, {
            title: "Open conversations",
            description: "Private view · 3 filters",
            icon: "view icon",
            children: [
              createComponent(SettingsCollection.Item.Status, { children: "Private" }),
              createComponent(SettingsCollection.Item.Actions, {
                children: [
                  createComponent(SettingsCollection.Item.Reorder, {
                    label: "Open conversations",
                    index: 0,
                    count: 2,
                    onMove: () => undefined,
                  }),
                  "Edit view",
                ],
              }),
            ],
          }),
        ],
      }),
    );
    const empty = renderToString(() =>
      createComponent(SettingsCollection, {
        title: "Templates",
        empty: "No templates yet",
      }),
    );

    expect(group).toContain('class="k2b-settings-group"');
    expect(group).toContain("Reset reading");
    expect(group).toContain("format control");
    expect(group).not.toContain("[object Object]");
    expect(collection).toContain('class="k2b-settings-collection__list"');
    expect(collection).toContain("New view");
    expect(collection).toContain("Private");
    expect(collection).toContain("Edit view");
    expect(collection).toContain('aria-label="Move Open conversations up"');
    expect(collection).toContain('aria-label="Move Open conversations down"');
    expect(collection).toMatch(/aria-label="Move Open conversations up"[^>]*disabled/);
    expect(collection).not.toMatch(/aria-label="Move Open conversations down"[^>]*disabled/);
    expect(collection).not.toContain("No saved views yet");
    expect(empty).toContain("No templates yet");
    expect(empty).toContain('data-variant="compact"');
  });

  test("lays one setting out as a row of name, field and source with a width by kind", () => {
    const row = renderToString(() =>
      createComponent(SettingsField, {
        id: "setting-retention",
        label: "Keep logs",
        description: "Older entries are deleted.",
        error: "At least 1.",
        width: "short",
        source: "Default",
        children: (control: { describedBy: () => string }) => `<input aria-describedby="${control.describedBy()}">`,
      }),
    );
    expect(row).toContain('id="setting-retention"');
    expect(row).toContain('data-width="short"');
    // Name and help, then the field with its message, then the source: one fixed order in every row.
    expect(row.indexOf("k2b-settings-field__copy")).toBeLessThan(row.indexOf("k2b-settings-field__control"));
    expect(row.indexOf("k2b-settings-field__error")).toBeGreaterThan(row.indexOf("k2b-settings-field__control"));
    expect(row.indexOf("k2b-settings-field__error")).toBeLessThan(row.indexOf("k2b-settings-field__source"));
    expect(row).toContain('<div class="k2b-settings-field__source">Default</div>');
    // Without a source the row has no empty source cell.
    const plain = renderToString(() => createComponent(SettingsField, { label: "Name", description: "", error: undefined, children: "x" }));
    expect(plain).toContain('data-width="long"');
    expect(plain).not.toContain("k2b-settings-field__source");

    const css = readFileSync(resolve(import.meta.dir, "../styles/layout-parity.css"), "utf8");
    // The row reads the field's own width, not the viewport, so a dialog and a page decide alike.
    expect(css).toContain("@container k2b-settings-field (min-width: 40rem)");
    expect(css).toContain("@container k2b-settings-section (min-width: 53.75rem)");
    expect(css).toMatch(/\.k2b-settings-field\[data-width="short"\][^{]+\{[^}]*max-width: 10rem/);
    expect(css).toMatch(/\.k2b-settings-field\[data-width="medium"\][^{]+\{[^}]*max-width: 17\.5rem/);
    // The section's heading and body sit in one layout box that becomes the group column.
    const section = renderToString(() => createComponent(SettingsSection, { title: "Name and logo", children: "rows" }));
    expect(section).toMatch(/<div class="k2b-settings-section__layout"><header class="k2b-settings-section__header">/);
  });

  test("aligns direct group fields with the group heading", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/layout-parity.css"), "utf8");
    const directFieldRule = css.match(/\.k2b-ui \.k2b-settings-group__body > \.k2b-settings-field\s*\{([^}]+)\}/)?.[1];
    const fieldRule = css.match(/\.k2b-ui \.k2b-settings-field\s*\{([^}]+)\}/)?.[1];
    const groupHeadingRule = [...css.matchAll(/\.k2b-ui \.k2b-settings-group__heading h3,[^{]+\{([^}]+)\}/g)]
      .map((match) => match[1])
      .find((rule) => rule?.includes("font-size"));

    expect(directFieldRule).toContain("padding: 0");
    expect(fieldRule).toContain("min-width: 0");
    expect(groupHeadingRule).toContain("font-size: 0.875rem");
  });

  test("renders changed fields and sticky or fixed save controls", () => {
    const field = renderToString(() =>
      createComponent(SettingsField, {
        label: "Endpoint",
        description: "Public service URL",
        changed: () => true,
        error: () => "Invalid URL",
        children: (control) =>
          createComponent(TextInput, { value: "", "aria-label": "Endpoint", "aria-describedby": control.describedBy() }),
      }),
    );
    const bar = renderToString(() =>
      createComponent(SettingsSaveBar, { changeCount: 2, loading: () => false, onDiscard: () => {}, onSave: () => {} }),
    );
    const footer = renderToString(() =>
      createComponent(SettingsPanelFooter, {
        changeCount: 1,
        loading: () => false,
        saveDisabled: () => true,
        onDiscard: () => {},
        onSave: () => {},
        saveVariant: "ai",
      }),
    );

    expect(field).toContain("Unsaved");
    expect(field).toContain('role="alert"');
    const describedBy = field.match(/aria-describedby="([^"]+)"/)?.[1]?.split(" ") ?? [];
    expect(describedBy).toHaveLength(2);
    for (const id of describedBy) expect(field).toContain(`id="${id}"`);
    expect(bar).toContain("2</strong> unsaved changes");
    expect(footer.replaceAll(/<!--.*?-->/g, "")).toContain("1</strong> unsaved change");
    expect(bar).toContain('role="status"');
    expect(bar).toContain('aria-live="polite"');
    expect(footer).toContain('role="status"');
    expect(footer).toContain('aria-live="polite"');
    expect(footer).toContain('data-variant="ai"');
    expect(footer.match(/disabled/g)?.length).toBe(1);

    // Cloud labels the save action with a floppy glyph on both surfaces; the
    // port rendered a bare text button.
    expect(bar).toContain("ti ti-device-floppy");
    expect(footer).toContain("ti ti-device-floppy");
    expect(bar).toContain("Save changes");
    expect(footer).toContain("Save changes");
  });

  test("compares setting values and safely parses API failures", async () => {
    expect(sameSettingValue({ enabled: true }, { enabled: true })).toBe(true);
    expect(sameSettingValue(["a", "b"], ["b", "a"])).toBe(false);

    const parsed = await readSettingsError(
      new Response(JSON.stringify({ message: "Validation failed", errors: { endpoint: "Required" } })),
      "Could not save",
    );
    const fallback = await readSettingsError(new Response("not json"), "Could not save");

    expect(parsed).toEqual({ message: "Validation failed", fields: { endpoint: "Required" } });
    expect(fallback).toEqual({ message: "Could not save", fields: {} });
  });
});

describe("SaveStatus", () => {
  test("names every state in one live region and offers Discard and Save only while something waits", () => {
    const saved = renderToString(() =>
      createComponent(SaveStatus, { state: "saved", savedAt: "10:42", onSave: () => {}, onDiscard: () => {} }),
    );
    expect(saved).toContain('role="status"');
    expect(saved).toContain("Saved 10:42");
    expect(saved).toContain('data-state="saved"');
    // Saved leaves both buttons in place but disabled, so the head keeps its width.
    expect(saved).toContain("disabled");

    const draft = renderToString(() => createComponent(SaveStatus, { state: "draft", onSave: () => {}, onDiscard: () => {} }));
    expect(draft).toContain("Draft");
    expect(draft).toContain(">Save<");

    const invalid = renderToString(() => createComponent(SaveStatus, { state: "invalid", invalidCount: 2 }));
    expect(invalid).toContain("Check 2 entries");
    expect(invalid).not.toContain(">Save<");

    const readOnly = renderToString(() => createComponent(SaveStatus, { state: "readonly", onSave: () => {}, onDiscard: () => {} }));
    expect(readOnly).toContain("Read only");
    expect(readOnly).not.toContain(">Save<");

    for (const [state, text] of [
      ["saving", "Saving"],
      ["failed", "Not saved"],
      ["unknown", "Outcome unclear"],
    ] as const) {
      expect(renderToString(() => createComponent(SaveStatus, { state }))).toContain(text);
    }
  });
});
