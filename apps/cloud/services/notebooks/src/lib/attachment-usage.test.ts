import { expect, test } from "bun:test";
import { attachmentUsageText } from "./attachment-usage";

test("the question before a file is deleted names the notes that use it, and how many of them are in the trash", () => {
  const texts = [
    { count: 0, trashed: 0 },
    { count: 1, trashed: 0 },
    { count: 1, trashed: 1 },
    { count: 2, trashed: 2 },
    { count: 3, trashed: 1 },
  ].map(attachmentUsageText);
  expect(texts).toEqual([
    { en: "No note uses it.", de: "Keine Notiz verwendet ihn." },
    { en: "1 note uses it.", de: "1 Notiz verwendet ihn." },
    { en: "1 note in the trash uses it.", de: "1 Notiz im Papierkorb verwendet ihn." },
    { en: "2 notes in the trash use it.", de: "2 Notizen im Papierkorb verwenden ihn." },
    { en: "3 notes use it, 1 of them in the trash.", de: "3 Notizen verwenden ihn, davon 1 im Papierkorb." },
  ]);
});
