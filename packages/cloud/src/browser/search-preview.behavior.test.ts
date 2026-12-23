import { expect, jest, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { isServer } from "solid-js/web";
import type { CloudResourceRef } from "../contracts";
import { createSearchPreview, SEARCH_PREVIEW_CACHE_SIZE, SEARCH_PREVIEW_DELAY_MS } from "./search-preview";

(isServer ? test.skip : test)("a form keeps its request also when every other kept preview holds an entry", async () => {
  const originalFetch = globalThis.fetch;
  let issued = 0;
  globalThis.fetch = Object.assign(
    async () => {
      issued += 1;
      return Response.json({ view: { version: 1, blocks: [] }, formId: `form-${issued}` });
    },
    { preconnect: originalFetch.preconnect },
  );
  jest.useFakeTimers();
  const [ref, setRef] = createSignal<CloudResourceRef>();
  const { preview, dispose } = createRoot((dispose) => ({ preview: createSearchPreview(ref), dispose }));
  const open = async (id: string) => {
    setRef({ type: "notebooks.note", id });
    jest.advanceTimersByTime(SEARCH_PREVIEW_DELAY_MS);
    for (let turn = 0; turn < 100 && preview().state !== "view"; turn += 1) await Promise.resolve();
    const shown = preview();
    if (shown.state !== "view" || !shown.form || !shown.draft) throw new Error(`No form for ${id}`);
    return { form: shown.form, draft: shown.draft };
  };
  try {
    for (let hit = 1; hit <= SEARCH_PREVIEW_CACHE_SIZE; hit += 1) (await open(`note-${hit}`)).draft.values = { text: "Unsent" };
    const { form } = await open("one-more");
    form.sent = { values: { text: "Sent" }, approved: false, settled: Promise.resolve({ status: "unknown" }) };
    expect((await open("note-1")).draft.values).toEqual({ text: "Unsent" });
    expect((await open("one-more")).form).toBe(form);
    expect(issued).toBe(SEARCH_PREVIEW_CACHE_SIZE + 1);

    // a preview nobody uses gives way again
    const untouched = await open("untouched");
    await open("another");
    expect((await open("untouched")).form).not.toBe(untouched.form);
    expect((await open("one-more")).form).toBe(form);
  } finally {
    dispose();
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
  }
});
