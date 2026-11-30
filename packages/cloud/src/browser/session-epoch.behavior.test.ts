import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as nav from "@k2b/ssr/nav";
import { createDomTestHarness } from "../../../ui/test/dom";
import { noteBrowserSession, SESSION_EPOCH_KEY } from "./session-epoch";

let cleanup = () => {};
beforeEach(() => {
  cleanup = createDomTestHarness().cleanup;
});
afterEach(() => {
  window.localStorage.removeItem(SESSION_EPOCH_KEY);
  cleanup();
});

test("a page with another browser session than the last one announces the change once; the same session stays quiet", () => {
  const announce = spyOn(nav, "announceSessionChange").mockImplementation(() => {});
  try {
    noteBrowserSession("sid-a");
    noteBrowserSession("sid-a");
    expect(announce).toHaveBeenCalledTimes(1);
    // An account switch or a renewal starts another session.
    noteBrowserSession("sid-b");
    expect(announce).toHaveBeenCalledTimes(2);
    // Signed out.
    noteBrowserSession(undefined);
    noteBrowserSession(undefined);
    expect(announce).toHaveBeenCalledTimes(3);
    expect(window.localStorage.getItem(SESSION_EPOCH_KEY)).toBe("");
  } finally {
    announce.mockRestore();
  }
});
