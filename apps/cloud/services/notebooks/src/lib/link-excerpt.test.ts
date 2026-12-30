import { expect, test } from "bun:test";
import { linkExcerpt } from "./link-excerpt";

test("a link card starts at prose and stops before an unrelated heading", () => {
  const md = "# Book\n\n```js\nthrow 1\n```\n\n## **Stage**\n\n[Here](note://Note02)\n\n## Next\nLater";
  expect(linkExcerpt("Book", md)).toEqual({ title: "Book", section: "Stage", text: "Here" });
  expect(linkExcerpt("Book", md, "heading-stage")?.text).toBe("Here");
  expect(linkExcerpt("Book", md, "heading-later")).toBeNull();
});
test("a link card leaves the first line of a notice out, in both forms", () => {
  for (const notice of [":::note Recipe\nMix flour.\n:::", "> [!recipe] Pancakes\n> Mix flour.", "> A quote"])
    expect(linkExcerpt("Book", `# Book\n\n${notice}\n\nHere`)?.text, notice).toBe("Here");
});
test("a link card names the section as the note shows it", () => {
  const md = "# Book\n\n1\\. snake_case_name\n---\n\nHere";
  expect(linkExcerpt("Book", md, "heading-1-snake-case-name")).toEqual({ title: "Book", section: "1. snake_case_name", text: "Here" });
});
test("an invalid numeric entity in the note cannot break a preview", () => {
  expect(linkExcerpt("Book", "Hello &#999999999;")?.text).toBe("Hello &#999999999;");
});
