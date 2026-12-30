import { expect, test } from "bun:test";
import { bodyQuotes, defaultReplyQuoteSource } from "./compose-quotation";

test.each([
  ["a Markdown quote line", "> Saturday at 11?\n\nYes.", true],
  ["an indented quote line", "   > Saturday at 11?", true],
  ["an HTML blockquote", "<BlockQuote>Saturday at 11?</BlockQuote>\n\nYes.", true],
  ["plain text", "Saturday at 11 works.", false],
  ["a greater-than sign inside a line", "Order 2 > 1, as agreed.", false],
  ["four spaces make code, not a quote", "    > not a quote", false],
  ["a shell prompt in a fenced code block", "Run this:\n\n```sh\n> echo hello\n```\n\nThanks.", false],
  ["an info block", "> [!warning] Wrong date\n> We meet on Sunday.\n\nYes.", false],
  ["a quote inside an info block", "> [!note]\n> > Saturday at 11?\n\nYes.", true],
  ["a quote below an info block", "> [!note]\n> Text\n\n> Saturday at 11?", true],
  ["a quotation that starts like an info block", "Bob wrote:\n> [!important] The room moved\n\nYes.", true],
  ["the same with Windows line ends", "Bob wrote:\r\n> [!important] The room moved\r\n\r\nYes.", true],
  ["an info block a blank line below such a line", "Bob wrote:\n\n> [!note] Mine\n> Text", false],
  ["a quote after a fenced code block", "```\ncode\n```\n\n> quoted", true],
])("bodyQuotes: %s", (_name, body, expected) => {
  expect(bodyQuotes(body)).toBe(expected);
});

test.each([
  ["info blocks only", "> [!a]\n\n"],
  ["words between info blocks", "word\n\n> [!a] t\n> b\n\n"],
])("bodyQuotes takes time in proportion to the length: %s", (_name, part) => {
  const time = (count: number) =>
    Math.min(
      ...Array.from({ length: 5 }, () => {
        const start = performance.now();
        expect(bodyQuotes(part.repeat(count))).toBe(false);
        return performance.now() - start;
      }),
    );
  time(1_000);
  // Four times the text takes about four times as long, and sixteen times if each block copies the whole text.
  expect(time(16_000) / time(4_000)).toBeLessThan(9);
});

test("defaultReplyQuoteSource: a choice wins; a reply quotes; a quoting body, a forward or a new message do not", () => {
  const quote = () => "quoted";
  const base = { intent: "reply", sourceMessageId: "Msg001", body: "Yes.", quote };
  expect(defaultReplyQuoteSource({ ...base, quoteSource: undefined })).toBe("quoted");
  expect(defaultReplyQuoteSource({ ...base, intent: "reply_all", quoteSource: undefined })).toBe("quoted");
  expect(defaultReplyQuoteSource({ ...base, quoteSource: null })).toBeNull();
  expect(defaultReplyQuoteSource({ ...base, quoteSource: "chosen" })).toBe("chosen");
  expect(defaultReplyQuoteSource({ ...base, body: "> Saturday?", quoteSource: undefined })).toBeNull();
  expect(defaultReplyQuoteSource({ ...base, intent: "forward", quoteSource: undefined })).toBeNull();
  expect(defaultReplyQuoteSource({ ...base, intent: undefined, quoteSource: undefined })).toBeNull();
  expect(defaultReplyQuoteSource({ ...base, sourceMessageId: undefined, quoteSource: undefined })).toBeNull();
});
