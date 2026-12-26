import type { Page } from "playwright";

/** Adds an item to the inventory and finds it in the table after a reload. */
export default async (page: Page) => {
  const name = `Label printer ${new Date().toISOString().slice(11, 19)}`;
  // Grids opens the base of the last visit, here the only one.
  await page.getByRole("navigation", { name: "Grids" }).getByRole("link", { name: "Items", exact: true }).click();
  // The overview names new records too, so the proof needs the table's own address.
  await page.waitForURL("**/items");
  const table = page.url();
  await page.getByRole("link", { name: "Item", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.endsWith("/neu"));
  await page.goto(table);
  await page.getByRole("table").getByText(name).waitFor();
};
