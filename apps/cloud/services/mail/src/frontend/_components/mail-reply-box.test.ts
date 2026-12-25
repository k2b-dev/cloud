import { expect, test } from "bun:test";
import { readMeanwhileCopies, withKeptReplyText } from "./mail-reply-box";

const SENT = "Thank you, Tue";
const TEXT = "Thank you, Tuesday at ten works.";

test("a reply that holds the kept text stays as it is", () => {
  expect(withKeptReplyText(TEXT, { text: TEXT, sent: SENT })).toBe(TEXT);
  expect(withKeptReplyText(`Hello,\n\n${TEXT} Ada joins.`, { text: `${TEXT}\n`, sent: "" })).toBe(`Hello,\n\n${TEXT} Ada joins.`);
});

test("a reply that still holds what was sent gets the kept text in that place only", () => {
  expect(withKeptReplyText(SENT, { text: TEXT, sent: SENT })).toBe(TEXT);
  expect(withKeptReplyText(`Hello,\n\n${SENT}\n\nAda`, { text: TEXT, sent: SENT })).toBe(`Hello,\n\n${TEXT}\n\nAda`);
});

test("any other reply keeps its text, and the whole kept text follows", () => {
  expect(withKeptReplyText("Thanks, Monday", { text: TEXT, sent: SENT })).toBe(`Thanks, Monday\n\n${TEXT}`);
  expect(withKeptReplyText("", { text: TEXT, sent: "" })).toBe(TEXT);
  // Part of a word is not the text.
  expect(withKeptReplyText("Yesterday", { text: "Yes", sent: "" })).toBe("Yesterday\n\nYes");
  expect(withKeptReplyText("Then we agree", { text: TEXT, sent: "Th" })).toBe(`Then we agree\n\n${TEXT}`);
});

test("copies that an earlier release stored as plain texts are read too", () => {
  expect(readMeanwhileCopies(JSON.stringify(["Earlier", { text: TEXT, sent: SENT }]))).toEqual([
    { text: "Earlier", sent: "" },
    { text: TEXT, sent: SENT },
  ]);
  expect(readMeanwhileCopies("A plain text")).toEqual([]);
});
