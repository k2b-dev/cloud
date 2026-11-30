import { describe, expect, test } from "bun:test";
import { compileFormPattern, formPatternError } from "./form-pattern";

describe("bounded form pattern grammar", () => {
  test("rejects 401 compiled states and keeps a bounded compilation cache", () => {
    expect(() => compileFormPattern("a{99}a{99}")).toThrow("Pattern too complex");
    const source = "cache-value";
    const first = compileFormPattern(source);
    expect(compileFormPattern(source)).toBe(first);
    for (let i = 0; i < 256; i++) compileFormPattern(`cache-${i}`);
    expect(compileFormPattern(source)).not.toBe(first);
  });
  test("unescaped slashes explain the supported literal escape", () => {
    expect(formPatternError("a/b")).toContain("\\/");
  });
  test.each([
    ["", ""],
    ["ä😀", "ä😀"],
    ["a\\/b", "a/b"],
    ["[\\/]", "/"],
    ["\\(a\\+\\)\\[\\]\\.\\?\\*\\{\\}\\|\\^\\$\\\\", "(a+)[].?*{}|^$\\"],
    [".", "😀"],
    ["\\d\\D\\w\\W\\s\\S", "1ä_! x"],
    ["[a-c0-2]+", "abc012"],
    ["[^a-c]+", "ä😀"],
    ["[\\d\\s]+", "1\t"],
    ["[\\D]+", "ä!"],
    ["[\\w]+", "a_Z0"],
    ["[\\W]+", "ä!"],
    ["[\\S]+", "ä!"],
    ["[\\]\\-]+", "]-"],
    ["[-a]+", "-aa"],
    ["[a-]+", "a--"],
    ["[😀-🙏]+", "😀🙏"],
    ["[^]", "\n"],
    ["(ab)", "ab"],
    ["(?:ab)", "ab"],
    ["a|bc", "bc"],
    ["(a|bc)d", "bcd"],
    ["a|", ""],
    ["a?", ""],
    ["a*", "aaa"],
    ["a+", "aaa"],
    ["a{2}", "aa"],
    ["a{2,}", "aaa"],
    ["a{2,4}", "aaaa"],
    ["a{0}", ""],
    ["(?:a*)*", "aaa"],
    ["(a+)+", "aaa"],
    ["(){100}", ""],
    [".{100}", "😀".repeat(100)],
  ])("matches supported construct %s", (source, value) => {
    const pattern = compileFormPattern(source);
    expect(pattern.test(value)).toBe(true);
    expect(pattern.stateCount).toBeLessThanOrEqual(400);
  });

  test.each([
    ["(a)\\1", "Backreferences"],
    ["\\0", "numeric escapes"],
    ["(?<x>a)\\k<x>", "named groups"],
    ["a(?=b)", "Lookaround"],
    ["a(?!b)", "Lookaround"],
    ["(?<=a)b", "Lookaround"],
    ["(?<!a)b", "Lookaround"],
    ["(?<name>a)", "named groups"],
    ["(?i:a)", "flags"],
    ["/a/i", "flags"],
    ["a*?", "Lazy"],
    ["a+?", "Lazy"],
    ["a??", "Lazy"],
    ["a{1,2}?", "Lazy"],
    ["a*+", "possessive"],
    ["a++", "possessive"],
    ["a?+", "possessive"],
    ["a{1}+", "possessive"],
    ["\\p{L}", "property escapes"],
    ["\\P{L}", "property escapes"],
    ["\\b", "boundary"],
    ["\\B", "boundary"],
    ["^abc", "always matches the whole value"],
    ["abc$", "always matches the whole value"],
    ["\\a", "Unsupported escape"],
    ["\\n", "Unsupported escape"],
    ["\\", "Unfinished escape"],
    ["[", "Unclosed character class"],
    ["(a", "Unclosed group"],
    ["a)", "Unexpected closing group"],
    ["[z-a]", "reversed"],
    ["[a-\\d]", "endpoints"],
    ["[\\d-z]", "endpoints"],
    ["a{2,1}", "reversed"],
    ["a{,2}", "Expected a repetition count"],
    ["a{2", "Unclosed repetition"],
    ["*a", "Unexpected metacharacter"],
    ["a]", "Unexpected metacharacter"],
    ["a{101}", "Pattern too complex"],
    ["a{0,101}", "Pattern too complex"],
    ["a{101,}", "Pattern too complex"],
    ["(a{100}){100}", "Pattern too complex"],
    ["a".repeat(201), "at most 200 characters"],
  ])("rejects unsupported or excessive pattern %s", (source, reason) => {
    expect(formPatternError(source)).toContain(reason);
    expect(() => compileFormPattern(source)).toThrow(reason);
  });

  test("empty classes, dot, anchors, and the input bound keep their exact semantics", () => {
    expect(compileFormPattern("[]").test("")).toBe(false);
    expect(compileFormPattern("[]").test("a")).toBe(false);
    expect(compileFormPattern(".").test("\n")).toBe(false);
    expect(compileFormPattern(".").test("\r")).toBe(false);
    expect(compileFormPattern(".").test("\u2028")).toBe(false);
    expect(compileFormPattern(".").test("\u2029")).toBe(false);
    expect(compileFormPattern("a").test("a\n")).toBe(false);
    expect(compileFormPattern("a").test("ba")).toBe(false);
    expect(compileFormPattern("a*").test("a".repeat(200))).toBe(true);
    expect(compileFormPattern("a*").test("a".repeat(201))).toBe(false);
  });

  test("whitespace matches the complete ECMAScript set and word and digit remain ASCII", () => {
    const spaces =
      "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
    const space = compileFormPattern("\\s");
    for (const point of spaces) expect(space.test(point)).toBe(true);
    for (const point of ["\u0085", "\u180e", "\u200b", "a"]) expect(space.test(point)).toBe(false);
    expect(compileFormPattern("\\w+").test("ä")).toBe(false);
    expect(compileFormPattern("\\d+").test("١")).toBe(false);
  });
});

describe("linear pattern matching", () => {
  test.each(["(a|aa)+b", "(a+)+b", "(a*)*b", "a*a*a*a*a*a*a*a*b", "(\\d|\\d\\d)+x"])("bounds pathological pattern %s", (source) => {
    const value = (source.includes("\\d") ? "1" : "a").repeat(200);
    const pattern = compileFormPattern(source);
    const start = performance.now();
    const matched = pattern.test(value);
    const elapsed = performance.now() - start;
    expect(matched).toBe(false);
    expect(elapsed).toBeLessThan(50);
    expect(pattern.test(value.slice(1) + (source.includes("\\d") ? "x" : "b"))).toBe(true);
  });

  test("matching never calls native RegExp", () => {
    const pattern = compileFormPattern("(a|aa)+b");
    const original = RegExp.prototype.exec;
    let matched: boolean;
    try {
      RegExp.prototype.exec = () => {
        throw new Error("Native matcher must not run");
      };
      matched = pattern.test("a".repeat(200));
    } finally {
      RegExp.prototype.exec = original;
    }
    expect(matched).toBe(false);
  });

  test.each([
    ["\\d{5}", "01234"],
    ["\\d{5}", "1234"],
    ["\\d{5}", "123456"],
    ["[A-Z]{2}-\\d{4}", "AB-1234"],
    ["[A-Z]{2}-\\d{4}", "ab-1234"],
    ["[A-Z]{2}-\\d{4}", "AB-1234\n"],
    ["(DE|AT)\\d{2,4}", "DE12"],
    ["(DE|AT)\\d{2,4}", "AT1234"],
    ["(DE|AT)\\d{2,4}", "DE1"],
    ["[A-Z]{2}\\d{2}[A-Z0-9]{11,30}", "DE89370400440532013000"],
    ["[A-Z]{2}\\d{2}[A-Z0-9]{11,30}", "DE89short"],
    ["[^@\\s]+@[^@\\s]+\\.[^@\\s]+", "lea@example.test"],
    ["[^@\\s]+@[^@\\s]+\\.[^@\\s]+", "lea@a"],
    ["[^@\\s]+@[^@\\s]+\\.[^@\\s]+", " lea@example.test"],
    ["ä+", "ää"],
    ["ä+", "a"],
    ["[äöü]+", "äöü"],
    ["[äöü]+", "Ä"],
    ["(?:ab|cd)+", "abcdab"],
    ["(?:ab|cd)+", "abc"],
    ["colou?r", "color"],
    ["colou?r", "colour"],
    ["colou?r", "colouur"],
    ["a{2,}", "aaaa"],
    ["a{2,}", "a"],
    ["(ab){0,2}", "abab"],
    ["(ab){0,2}", "ababab"],
    ["\\w+", "a_Z09"],
    ["\\w+", "ä"],
    ["\\W+", "ä!"],
    ["\\D+", "abc"],
    ["\\s+", "\t \ufeff"],
    ["\\S+", "ä😀"],
    [".", "😀"],
    [".", "\n"],
    ["[😀-🙏]", "😀"],
    ["[^]", "\n"],
    ["", ""],
    ["a|", ""],
    ["(a*)*b", "aaab"],
  ])("agrees with native Unicode whole-value matching: %s on %j", (source, value) => {
    const match = new RegExp(`^(?:${source})$`, "u").exec(value);
    const native = match !== null && match[0].length === value.length;
    expect(compileFormPattern(source).test(value)).toBe(native);
  });
});
