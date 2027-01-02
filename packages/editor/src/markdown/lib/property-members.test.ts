import { describe, expect, test } from "bun:test";
import {
  applyTextChanges,
  changeMembers,
  maskPeople,
  type OwnProperties,
  readProperties,
  setProperty,
  settleProperties,
  withoutPeople,
} from "./property-block";

const BODY = "# Trip\n\nText\n";
const [ADA, BEN] = ["user:11111111-1111-4111-8111-111111111111", "user:22222222-2222-4222-8222-222222222222"];
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.map((line) => `${line}\n`).join("")}:::\n`;
const change = (text: string, key: string, members: Parameters<typeof changeMembers>[2]) =>
  applyTextChanges(text, changeMembers(text, key, members));
const settle = (text: string, own: OwnProperties) => applyTextChanges(text, settleProperties(text, own));

describe("a property with people, tags or links", () => {
  test("holds a line for each of them, which read as one value", () => {
    const one = change(BODY, "owner", { add: [ADA] });
    expect(one).toBe(`${block(`owner: ${ADA}`)}${BODY}`);
    const two = change(one, "owner", { add: [BEN, ADA] });
    expect(two).toBe(`${block(`owner: ${ADA}`, `owner: ${BEN}`)}${BODY}`);
    expect(readProperties(two)).toEqual([{ key: "owner", value: `${ADA}, ${BEN}` }]);
    expect(change(two, "owner", { remove: [ADA] })).toBe(`${block(`owner: ${BEN}`)}${BODY}`);
    expect(change(two, "owner", { remove: [ADA, BEN] })).toBe(BODY);
  });

  test("takes one out of a line that a person wrote with several, and puts one back in its place", () => {
    const text = `${block("topics: #garden, #harvest, #soil", "status: open")}${BODY}`;
    expect(change(text, "topics", { remove: ["#harvest"] })).toBe(`${block("topics: #garden, #soil", "status: open")}${BODY}`);
    const back = change(`${block("topics: #garden", "topics: #soil")}${BODY}`, "topics", { add: ["#harvest"], after: "#garden" });
    expect(readProperties(back)).toEqual([{ key: "topics", value: "#garden, #harvest, #soil" }]);
  });

  test("a whole value replaces the one before it", () => {
    const text = `${block("topics: #garden", "topics: #soil")}${BODY}`;
    const set = (value: string | null) => applyTextChanges(text, setProperty(text, "topics", value));
    expect(readProperties(set("#soil, #seed"))).toEqual([{ key: "topics", value: "#soil, #seed" }]);
    expect(set(null)).toBe(BODY);
  });

  test("a word stays a word: two lines of a text are not put together", () => {
    expect(readProperties(`${block("status: open", "status: done")}${BODY}`)).toEqual([{ key: "status", value: "open" }]);
  });
});

describe("two people at the same moment", () => {
  test("what both add stays, and a line outside the block comes back into it", () => {
    const text = `${block(`owner: ${ADA}`, `owner: ${BEN}`)}${BODY}`;
    expect(settle(text, new Map([["owner", new Set([BEN])]]))).toBe(text);
    const apart = `${block("status: open")}owner: ${BEN}\n${BODY}`;
    expect(settle(apart, new Map([["owner", new Set([BEN])]]))).toBe(`${block("status: open", `owner: ${BEN}`)}${BODY}`);
  });

  test("the same one from both stays once", () => {
    const text = `${block("topics: #garden", "topics: #garden")}${BODY}`;
    expect(readProperties(settle(text, new Map([["topics", new Set(["#garden"])]])))).toEqual([{ key: "topics", value: "#garden" }]);
  });
});

describe("a text for somebody who may not see who is named", () => {
  const text = `${block(`owner: ${ADA}`, `owner: ${BEN}`, "status: open")}# Trip\n\nuser:${ADA.slice(5)} in the text\n`;
  test("has no account in its properties and keeps everything else", () => {
    expect(withoutPeople(text)).toBe(`${block("status: open")}# Trip\n\nuser:${ADA.slice(5)} in the text\n`);
    expect(withoutPeople(BODY)).toBe(BODY);
  });
  test("or has spaces in their place, so that every position stays", () => {
    const masked = maskPeople(text);
    expect(masked).toHaveLength(text.length);
    expect(masked.slice(0, masked.indexOf("# Trip"))).not.toContain("user:");
    expect(masked.slice(masked.indexOf("# Trip"))).toBe(text.slice(text.indexOf("# Trip")));
  });
});
