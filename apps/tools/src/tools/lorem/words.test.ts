import { afterEach, expect, spyOn, test } from "bun:test";
import { loremMessages } from "./messages";
import { maxCount, placeholderText } from "./words";

const random = spyOn(Math, "random").mockReturnValue(0);
afterEach(() => random.mockClear());

test("the amount is the number of paragraphs, sentences or words", () => {
  expect(placeholderText("paragraphs", 3)).toHaveLength(3);
  expect(placeholderText("sentences", 4)[0]!.match(/\./g)).toHaveLength(4);
  expect(placeholderText("words", 5)).toEqual(["Lorem lorem lorem lorem lorem."]);
  expect(maxCount).toEqual({ paragraphs: 20, sentences: 50, words: 500 });
});

test("the words are complete in German", () => {
  expect(loremMessages.check()).toEqual([]);
  expect(loremMessages.resolve(["de"]).t.countDescriptionParagraphs).toBe("Absätze pro Durchlauf");
});
