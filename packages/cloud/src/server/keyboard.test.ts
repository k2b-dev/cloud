import { describe, expect, test } from "bun:test";
import { requestKeyboardPlatform } from "./keyboard";

const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const linux = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const of = (headers: Record<string, string>) => requestKeyboardPlatform(new Headers(headers));

describe("requestKeyboardPlatform", () => {
  test("the client hint decides first: macOS, iOS and iPadOS are Apple keyboards", () => {
    expect(of({ "Sec-CH-UA-Platform": '"macOS"' })).toBe("apple");
    expect(of({ "Sec-CH-UA-Platform": '"iOS"' })).toBe("apple");
    expect(of({ "Sec-CH-UA-Platform": '"Windows"', "User-Agent": mac })).toBe("other");
    expect(of({ "Sec-CH-UA-Platform": '"Linux"' })).toBe("other");
  });

  test("without the hint the User-Agent decides; an iPad sends a Mac User-Agent", () => {
    expect(of({ "User-Agent": mac })).toBe("apple");
    expect(of({ "User-Agent": iphone })).toBe("apple");
    expect(of({ "User-Agent": windows })).toBe("other");
    expect(of({ "User-Agent": linux })).toBe("other");
  });

  test("a request with neither shows the other keyboards' caps", () => {
    expect(of({})).toBe("other");
    expect(of({ "Sec-CH-UA-Platform": "" })).toBe("other");
  });
});
