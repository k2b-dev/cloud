import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as nav from "@k2b/ssr/nav";
import { createDomTestHarness } from "../../../ui/test/dom";
import { noteBrowserSession, SESSION_EPOCH_KEY, watchSessionRequests } from "./session";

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

test("blocked storage still announces: the page cannot tell whether the session changed", () => {
  const announce = spyOn(nav, "announceSessionChange").mockImplementation(() => {});
  const read = spyOn(window.Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  try {
    noteBrowserSession("sid-a");
    expect(announce).toHaveBeenCalledTimes(1);
  } finally {
    read.mockRestore();
    announce.mockRestore();
  }
});

test("a sign-in, sign-out or renewal request announces when it starts and when its answer arrives; reads and polling do not", async () => {
  const answers: (() => void)[] = [];
  window.fetch = Object.assign(
    (_input: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>((resolve) => answers.push(() => resolve(new Response("{}")))),
    { preconnect: fetch.preconnect },
  );
  watchSessionRequests();
  const announce = spyOn(nav, "announceSessionChange").mockImplementation(() => {});
  try {
    const login = window.fetch("/api/auth/login", { method: "POST" });
    // Before the answer sets the cookie, and before the page navigates anywhere.
    expect(announce).toHaveBeenCalledTimes(1);
    answers.shift()!();
    await login;
    await Promise.resolve();
    expect(announce).toHaveBeenCalledTimes(2);

    const renew = window.fetch(new Request(new URL("/pwa/_auth/session/renew", window.location.href), { method: "POST" }));
    answers.shift()!();
    await renew;
    await Promise.resolve();
    expect(announce).toHaveBeenCalledTimes(4);

    for (const [url, method] of [
      ["/api/auth/session", "GET"],
      ["/api/auth/app-approval/v1/login/status", "POST"],
      ["/api/mail/messages", "POST"],
    ] as const) {
      const quiet = window.fetch(url, { method });
      answers.shift()!();
      await quiet;
    }
    await Promise.resolve();
    expect(announce).toHaveBeenCalledTimes(4);
  } finally {
    announce.mockRestore();
  }
});
