import { expect, test } from "bun:test";
import { lettersOf } from "../test/font-letters";
import { fontFiles } from "./fonts";
import { textFonts } from "./state";

test.each([...textFonts])("the file of the font %s has all letters of German, and the signs beside them", async (font) => {
  const letters = lettersOf(await Bun.file(fontFiles[font].file).bytes());
  const wanted = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzäöüÄÖÜßéèêàçñ€0123456789.,;:!?-–()/&%+„“’ ";
  expect([...wanted].filter((letter) => !letters.has(letter.codePointAt(0)!))).toEqual([]);
  // The reader itself tells letters that are not there.
  expect(letters.has("Ж".codePointAt(0)!)).toBe(false);
});
