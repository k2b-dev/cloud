import { afterAll, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { TOC_SCROLL_EVENT } from "../detail/events";
import { NOTE_HEAD_EVENT, type NoteHeadEventDetail } from "./head-events";

const dom = createDomTestHarness();
const { createNoteHead } = await import("./head-store");
const { noteHeadOf } = await import("./note-head.fixture");
afterAll(() => dom.cleanup());

test("a heading asked for before the editor is there is shown once it is, the last one only", async () => {
  const { head, dispose } = createRoot((dispose) => ({
    dispose,
    head: createNoteHead({
      notebookId: "book01",
      data: () => noteHeadOf("# Plan"),
      locale: () => "en",
      timeZone: "UTC",
      now: "2026-10-01T00:00:00.000Z",
      me: "user01",
      live: true,
    }),
  }));
  await Promise.resolve();
  const seen: string[] = [];
  const onPlace = (event: Event) => {
    event.preventDefault();
    seen.push((event as CustomEvent<{ id: string }>).detail.id);
  };
  const speak = () =>
    window.dispatchEvent(
      new CustomEvent<NoteHeadEventDetail>(NOTE_HEAD_EVENT, { detail: { noteId: "note01", outline: [], ownContents: false, words: 1 } }),
    );
  try {
    head.openHeading("rules");
    head.openHeading("site");
    // The editor speaks first and listens in the same turn.
    speak();
    window.addEventListener(TOC_SCROLL_EVENT, onPlace);
    await Promise.resolve();
    expect(seen).toEqual(["site"]);
    speak();
    await Promise.resolve();
    expect(seen).toEqual(["site"]);
    head.openHeading("rules");
    expect(seen).toEqual(["site", "rules"]);
  } finally {
    window.removeEventListener(TOC_SCROLL_EVENT, onPlace);
    dispose();
  }
});
