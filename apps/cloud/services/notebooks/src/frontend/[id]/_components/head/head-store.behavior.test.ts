import { afterAll, expect, spyOn, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { PRESENCE_EVENT, PRESENCE_LOCATIONS_EVENT, TOC_SCROLL_EVENT } from "../detail/events";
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

test("the headings follow the text of the editor, and each keeps its key", async () => {
  const { extractOutline } = await import("../../../../lib/note-insights");
  const text = "# Plan\n## One\n## Two\n## Three";
  const { head, dispose } = createRoot((dispose) => ({
    dispose,
    head: createNoteHead({
      notebookId: "book01",
      data: () => noteHeadOf(text),
      locale: () => "en",
      timeZone: "UTC",
      now: "2026-10-01T00:00:00.000Z",
      me: "user01",
      live: true,
    }),
  }));
  await Promise.resolve();
  const write = (markdown: string) =>
    window.dispatchEvent(
      new CustomEvent<NoteHeadEventDetail>(NOTE_HEAD_EVENT, {
        detail: { noteId: "note01", outline: extractOutline(markdown), ownContents: false, words: 1 },
      }),
    );
  const shown = () => head.headings().map(({ key, text }) => [key, text]);
  try {
    write(text.replace("## One", "## News\n## One"));
    expect(shown()).toEqual([
      [3, "News"],
      [0, "One"],
      [1, "Two"],
      [2, "Three"],
    ]);
    write(text.replace("## Two", "## Two and more"));
    expect(shown()).toEqual([
      [0, "One"],
      [1, "Two and more"],
      [2, "Three"],
    ]);
    expect(head.html()).toContain("Two and more");
    // nothing moves away under a press on the contents
    const contents = document.body.appendChild(document.createElement("div"));
    contents.className = "nb-contents";
    contents.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    write(text.replace("## One", "## News\n## One"));
    expect(shown()).toHaveLength(3);
    contents.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(shown()).toHaveLength(3);
    while (shown().length === 3) await Bun.sleep(20);
    expect(shown().map(([, text]) => text)).toEqual(["News", "One", "Two", "Three"]);
    contents.remove();
  } finally {
    dispose();
  }
});

test("who writes where and a comparison that comes late stay with their own note", async () => {
  const text = "# Plan\n## One\n## Two\n## Three";
  const answers: ((response: Response) => void)[] = [];
  const answer = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => new Promise<Response>((resolve) => answers.push(resolve)), { preconnect: () => {} }),
  );
  const [data, setData] = createSignal(noteHeadOf(text, { yesterday: "failed" }));
  const { head, dispose } = createRoot((dispose) => ({
    dispose,
    head: createNoteHead({
      notebookId: "book01",
      data,
      locale: () => "en",
      timeZone: "UTC",
      now: "2026-10-01T00:00:00.000Z",
      me: "user01",
      live: true,
    }),
  }));
  await Promise.resolve();
  try {
    const heading = head.headings()[1]!.id;
    window.dispatchEvent(new CustomEvent(PRESENCE_EVENT, { detail: [{ userId: "user02", displayName: "Jonas Kern", color: "teal" }] }));
    window.dispatchEvent(new CustomEvent(PRESENCE_LOCATIONS_EVENT, { detail: { user02: { headingId: heading, writing: true } } }));
    expect(head.html()).toContain("Jonas Kern");
    head.compareAgain();
    expect(head.html()).toContain('aria-busy="true"');
    // The next note names its headings alike.
    setData(noteHeadOf(text, { noteId: "note02", yesterday: "failed" }));
    expect(head.html()).not.toContain("Jonas Kern");
    expect(head.html()).toContain('aria-busy="false"');
    head.compareAgain();
    expect(answers).toHaveLength(2);
    const compared = () => Response.json({ version: { contentMd: "# Plan" } });
    answers[1]!(compared());
    while (head.html().includes("data-nb-compare")) await Bun.sleep(1);
    answers[0]!(compared());
    await Bun.sleep(20);
    expect(head.html()).not.toContain("data-nb-compare");
    expect(head.headings().every(({ changed }) => changed)).toBe(true);
  } finally {
    answer.mockRestore();
    dispose();
  }
});
