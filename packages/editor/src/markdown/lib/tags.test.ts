import { describe, expect, test } from "bun:test";
import { TAG_REGEX } from "../_lib/inline-syntax";
import { noteTags, tagsIn } from "./note-tags";
import { findTags, hashWordAt, isTagName, isTagStart, normalizeTag, TAG_MAX_LENGTH, tagMayStart } from "./tags";
import { TAG_CASES } from "./tags.fixture";

describe("the tags of a note", () => {
  test.each(TAG_CASES)("%s", (_name, markdown, tags) => {
    expect(noteTags(markdown)).toEqual([...tags]);
  });

  test("a note without text has none", () => {
    expect(noteTags(null)).toEqual([]);
    expect(noteTags("")).toEqual([]);
  });

  test("each range covers the # and the name as it is written", () => {
    const text = "Über #Größe/Länge.";
    expect(tagsIn(text).map(({ name, written, from, to }) => [name, written, text.slice(from, to)])).toEqual([
      ["größe/länge", "Größe/Länge", "#Größe/Länge"],
    ]);
  });

  test("blocks that draw their own view have none", () => {
    expect(noteTags(":::query\nsource: notes\ntag: #garden\n:::\n\n#kept")).toEqual(["kept"]);
    expect(noteTags("@facts\n:::data\nowner: #garden\n:::\n\n#kept")).toEqual(["kept"]);
    // The kind of a property says whether its values are tags, not the text.
    expect(noteTags("@_properties\n:::data\ntopics: #garden\n:::\n\n#kept")).toEqual(["kept"]);
  });
});

describe("the name of a tag", () => {
  test("has one spelling for every comparison", () => {
    expect(["#Garden", " garden ", "GARDEN"].map(normalizeTag)).toEqual(["garden", "garden", "garden"]);
    expect(normalizeTag("Cafe\u0301")).toBe("caf\u00e9");
    expect(normalizeTag("GRÖSSE")).toBe("grösse");
  });

  test("is checked as a whole", () => {
    expect(["garden", "ä", "house/garden", "a-b_c1"].every(isTagName)).toBe(true);
    expect(["", "1", "a b", "house/", "/a", "a//b", "#a", "a."].some(isTagName)).toBe(false);
    expect(["", "a", "house/", "house/g"].every(isTagStart)).toBe(true);
    expect(["1", "a ", "a//", "a."].some(isTagStart)).toBe(false);
  });

  test("ends at the longest name the index and an address take", () => {
    const longest = "a".repeat(TAG_MAX_LENGTH);
    expect(findTags(`#${longest}`)).toHaveLength(1);
    expect(findTags(`#${longest}a`)).toEqual([]);
    expect(hashWordAt(`#${longest}a`, 0)).toBeNull();
    expect(isTagName(`${longest}a`)).toBe(false);
  });

  test("is the same in the pattern that the package exports", () => {
    const longest = "a".repeat(TAG_MAX_LENGTH);
    const texts = ["#Garden(#no) (#a/b_1/ ##no #a#no ((#no", `#${longest} #${longest}a #${longest}/ #${longest}/a #b`];
    for (const text of [...TAG_CASES.map(([, markdown]) => markdown), ...texts])
      expect(
        Array.from(text.matchAll(TAG_REGEX), ({ index, 1: before, 2: name }) => [index + before!.length, name]),
        text,
      ).toEqual(findTags(text).map(({ from, written }) => [from, written]));
    expect(Array.from("(#a) #b".matchAll(TAG_REGEX), ([, before, name]) => [before, name])).toEqual([
      ["(", "a"],
      [" ", "b"],
    ]);
    expect(TAG_REGEX.global).toBe(true);
  });

  test("starts only where a word starts", () => {
    expect(["#a", " #a", "\n#a", "(#a", " (#a"].every((text) => tagMayStart(text, text.indexOf("#")))).toBe(true);
    expect(["a#a", "*#a", "a(#a", "/#a", "##a"].some((text) => tagMayStart(text, text.lastIndexOf("#")))).toBe(false);
  });
});
