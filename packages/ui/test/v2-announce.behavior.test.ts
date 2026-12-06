import { expect, test } from "bun:test";
import { isServer } from "solid-js/web";
import { announce } from "../src/v2/announce";
import { createDomTestHarness } from "./dom";

// Let the public 250 ms burst settle, including when its originating window has closed.
const settle = () => Bun.sleep(300);

test.skipIf(isServer)("closing a document cancels news still waiting in its announcement burst", async () => {
  const dom = createDomTestHarness();
  announce("Older runs loaded.");
  await dom.cleanup();
  await settle();
  expect(dom.document.querySelector('[data-k2-part="Announcer"]')).toBeNull();
});

test.skipIf(isServer)("pending news belongs to its original document and never reaches the next one", async () => {
  const first = createDomTestHarness();
  announce("Old document's news.");
  await first.cleanup();
  const next = createDomTestHarness();
  try {
    await settle();
    expect(next.document.querySelector('[data-k2-part="Announcer"]')).toBeNull();
    announce("New document's news.");
    await settle();
    expect(next.document.querySelector('[data-k2-news="polite"]')?.textContent).toBe("New document's news.");
  } finally {
    await next.cleanup();
  }
});
