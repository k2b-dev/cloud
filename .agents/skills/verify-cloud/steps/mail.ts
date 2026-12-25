import type { Page } from "playwright";
import { pressUntil } from "../../../../scripts/fixtures/browser-smoke";

/** Reads the conversation, writes a reply and finds the draft again after a reload. Nothing is sent. */
export default async (page: Page) => {
  const reply = `Thank you, noted at ${new Date().toISOString().slice(11, 19)}`;
  await page
    .getByRole("tree", { name: "Mailboxes" })
    .getByRole("link", { name: /^Mail browser smoke/ })
    .first()
    .click();
  const reader = page.getByRole("region", { name: "Message", exact: true });
  await pressUntil(page.getByRole("list", { name: "Conversation list" }).getByRole("link").first(), reader, 20_000);
  await reader
    .getByRole("article", { name: /^Customer/ })
    .getByText("Please confirm that the reply composer stays focused.")
    .waitFor();
  const box = reader.locator('[data-mail-reply-box="mail"]');
  const editor = box.locator('[contenteditable="true"]').first();
  await pressUntil(reader.getByRole("button", { name: "Reply", exact: true }).last(), editor, 20_000);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(reply);
  await editor.getByText(reply).waitFor();
  await box.locator('[data-mail-save-status="saved"]').waitFor({ state: "attached" });
  await page.reload();
  await editor.getByText(reply).waitFor();
};
