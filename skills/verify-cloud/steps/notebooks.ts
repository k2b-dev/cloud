import type { Page } from "playwright";
import { waitInPageAsync } from "../../../packages/ui/test/browser";

/** Writes a line into the note that Notebooks opens and finds it again after a reload. */
export default async (page: Page) => {
  const line = `Packed at ${new Date().toISOString().slice(11, 19)}`;
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n${line}`);
  // The editor sends its text over a WebSocket. The server's copy proves that it arrived.
  const content = `${new URL(page.url()).pathname.replace("/app/", "/api/")}/content`;
  await waitInPageAsync(
    page,
    "the server has the typed line",
    async ([url, text]: readonly [string, string]) => (await (await fetch(url)).text()).includes(text),
    { arg: [content, line] as const, polling: 500, timeout: 20_000 },
  );
  await page.reload();
  await editor.getByText(line).waitFor();
};
