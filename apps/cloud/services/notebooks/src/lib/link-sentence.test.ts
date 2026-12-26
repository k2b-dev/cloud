import { expect, test } from "bun:test";
import { linkSentence } from "./link-sentence";

const id = "Abc123";

test("the words around the link stand without Markdown", () => {
  expect(linkSentence(`Intro\n\nThe **stage** opens with [Plan](note://${id}#site), as _agreed_.\n\nMore`, id)).toBe(
    "The stage opens with Plan, as agreed.",
  );
  expect(linkSentence(`- [ ] Read [Plan](note://${id}) first`, id)).toBe("Read Plan first");
  expect(linkSentence(`## About [Plan](note://${id}) here`, id)).toBe("About Plan here");
});

test("a link that stands alone has no sentence", () => {
  for (const line of [
    `[Plan](note://${id})`,
    `- [Plan](note://${id})`,
    `- [ ] [Plan](note://${id}).`,
    `> [Plan](note://${id})`,
    `| [Plan](note://${id}) |`,
    "No link here",
    "",
  ])
    expect(linkSentence(line, id)).toBeNull();
  expect(linkSentence(null, id)).toBeNull();
});

test("a long line is cut between words around the link", () => {
  const sentence = linkSentence(`${"before ".repeat(30)}[Plan](note://${id}) ${"after ".repeat(30)}`, id)!;
  expect(sentence).toStartWith("… before");
  expect(sentence).toContain("before Plan after");
  expect(sentence).toEndWith("after …");
  expect(sentence.length).toBeLessThan(95);
});

test("only the link to this note counts, and nothing of another line is told", () => {
  const text = `Other line with [Wages](note://Zzz999)\nMeet at [Plan](note://${id}) today\nThird line`;
  expect(linkSentence(text, id)).toBe("Meet at Plan today");
});
