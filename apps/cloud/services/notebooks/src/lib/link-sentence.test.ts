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

test("the spaces around the link are the note's own, and marks around it leave none behind", () => {
  for (const [line, sentence] of [
    [`Tell **everybody** about [Plan](note://${id}) & <b>more</b>`, "Tell everybody about Plan & more"],
    [`See [Plan](note://${id}) – then "call"`, 'See Plan – then "call"'],
    [`See [Plan](note://${id}) - then call`, "See Plan - then call"],
    [`See [Plan](note://${id}) "again" 🎉`, 'See Plan "again" 🎉'],
    [`See [Plan](note://${id}) 🎉`, "See Plan 🎉"],
    [`The office (see [Plan](note://${id})) opens`, "The office (see Plan) opens"],
    [`Two [Plan](note://${id})s of "[Plan](note://${id})"`, 'Two Plans of "Plan"'],
    [`Read **[Plan](note://${id})** and *[Plan](note://${id}) today*`, "Read Plan and Plan today"],
    [`| Gate | [Plan](note://${id}) | 12 |`, "Gate Plan 12"],
  ])
    expect(linkSentence(line!, id)).toBe(sentence!);
});

test("a link that stands alone has no sentence", () => {
  for (const line of [
    `[Plan](note://${id})`,
    `- [Plan](note://${id})`,
    `- [ ] [Plan](note://${id}).`,
    `> [Plan](note://${id})`,
    `([Plan](note://${id}))`,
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
