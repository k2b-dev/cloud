import type { Page } from "playwright";
import { pressUntil } from "../../../../scripts/fixtures/browser-smoke";

/** Creates a task, finds it after a reload and checks it off. */
export default async (page: Page) => {
  const title = `Print badges ${new Date().toISOString().slice(11, 19)}`;
  await page
    .getByRole("navigation", { name: "Spaces", exact: true })
    .getByRole("link", { name: /^Demo space/ })
    .click();
  await page.getByRole("heading", { name: "Demo space" }).waitFor();
  await page.getByRole("link", { name: "New task", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Title" }).fill(title);
  await dialog.getByRole("button", { name: "Create Task" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.reload();
  const list = page.getByRole("group", { name: "List", exact: true });
  await list.getByRole("link", { name: title }).waitFor();
  await pressUntil(list.getByRole("checkbox", { name: title }), page.getByText("Item completed"), 20_000);
  await list.getByRole("link", { name: title }).waitFor({ state: "hidden" });
};
