import { expect, test } from "bun:test";
import { linkExcerpt } from "./link-excerpt";

test("a link card starts at prose and stops before an unrelated heading", () => {
  const md = "# Book\n\n```js\nthrow 1\n```\n\n## **Stage**\n\n[Here](note://Note02)\n\n## Next\nLater";
  expect(linkExcerpt("Book", md)).toEqual({ title: "Book", section: "Stage", text: "Here" });
  expect(linkExcerpt("Book", md, "heading-stage")?.text).toBe("Here");
  expect(linkExcerpt("Book", md, "heading-later")).toBeNull();
});
test("an invalid numeric entity in the note cannot break a preview", () => {
  expect(linkExcerpt("Book", "Hello &#999999999;")?.text).toBe("Hello &#999999999;");
});
