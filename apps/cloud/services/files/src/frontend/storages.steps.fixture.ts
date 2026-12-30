import type { Page } from "playwright";
import { press } from "./files-shell.fixture";

// The steps a person takes with a whole storage, for the tests and the pictures. They work in both languages.

/** Opens the dialog for a new storage with whatever button for it is in sight. */
export const openNew = async (tab: Page) => {
  await press(
    tab
      .getByRole("button", { name: /^(Neue Ablage|New storage)$/ })
      .filter({ visible: true })
      .first(),
  );
  await tab.locator('[data-k2-part="Dialog"]').last().getByRole("textbox", { name: "Name" }).waitFor();
};

/** Looks for somebody in "Share with" and takes the first one found. */
export const share = async (tab: Page, search: string) => {
  const dialog = tab.locator('[data-k2-part="Dialog"]').last();
  const field = dialog.locator('[data-k2-part="Lookup"] input');
  if ((await field.count()) === 0) await press(dialog.getByRole("button", { name: /^(Hinzufügen|Add)/ }));
  await field.fill(search);
  await press(dialog.locator('[data-k2-part="Lookup"] [role="option"]', { hasText: search }).first());
};

/** The menu with the permission of somebody in the open dialog. */
export const levelOf = (tab: Page, name: string) =>
  tab
    .locator('[data-k2-part="Dialog"]')
    .last()
    .locator('[data-k2-part="Row"]', { hasText: name })
    .getByRole("button", { name: /^(Ansehen|Bearbeiten|Verwalten|View|Edit|Manage)$/ });

/** The faces in the head, and on the phone the row under it. */
export const accessButton = (tab: Page) =>
  tab.locator('[data-k2-part="Pane"] .k2-btn:has([data-k2-part="Avatar.Stack"])').filter({ visible: true });

/** The menu of a storage in the sidebar. */
export const rowMenu = async (tab: Page, storage: string) => {
  const link = tab.locator(`nav a[href="/app/files/${storage}"]`).first();
  await link.hover();
  await press(link.locator("xpath=..").getByRole("button").last());
};
