import { describe, expect, it } from "bun:test";
import { isComposingKey } from "./keyboard";

describe("isComposingKey", () => {
  it("is true while an input method composes", () => {
    expect(isComposingKey({ isComposing: true, keyCode: 13 })).toBe(true);
  });

  it("is true for Safari's Enter that ends a composition (isComposing false, keyCode 229)", () => {
    expect(isComposingKey({ isComposing: false, keyCode: 229 })).toBe(true);
  });

  it("is false for a plain Enter", () => {
    expect(isComposingKey({ isComposing: false, keyCode: 13 })).toBe(false);
  });

  it("is false for an event without a legacy key code", () => {
    expect(isComposingKey({ isComposing: false, keyCode: 0 })).toBe(false);
  });
});
