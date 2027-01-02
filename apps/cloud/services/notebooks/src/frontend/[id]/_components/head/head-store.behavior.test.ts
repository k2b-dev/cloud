import { afterAll, expect, spyOn, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { PRESENCE_EVENT, PRESENCE_LOCATIONS_EVENT, TOC_SCROLL_EVENT } from "../detail/events";
import {
  NOTE_HEAD_EVENT,
  type NoteHeadEventDetail,
  SHOW_FILE_EVENT,
  type ShowFileEventDetail,
  TASK_TOGGLE_EVENT,
  type TaskToggleEventDetail,
} from "./head-events";

const dom = createDomTestHarness();
const { toast } = await import("@k2b/ui");
const { drawnInEditor, partsOf } = await import("../../../../lib/drawn-parts");
const { extractHeadingLines, outlineSections } = await import("../../../../lib/note-insights");
const { noteTags } = await import("@k2b/editor/markdown/lib/note-tags");
const { createNoteHead } = await import("./head-store");
const { noteHeadOf } = await import("./note-head.fixture");
const { readProperties } = await import("@k2b/editor/markdown/lib/property-block");
afterAll(() => dom.cleanup());
/** How often the page said that a press was not carried out. */
const told = () => (dom.document.body.textContent ?? "").split("Not carried out").length - 1;

/** What the editor says of a text. */
const detailOf = (text: string, writable: boolean | null): NoteHeadEventDetail => {
  const parts = partsOf(drawnInEditor(text));
  return {
    noteId: "note01",
    outline: outlineSections(text, extractHeadingLines(text), parts.tasks),
    ownContents: false,
    words: 1,
    textBytes: new TextEncoder().encode(text).length,
    tags: noteTags(text),
    properties: readProperties(text),
    ...parts,
    writable,
  };
};

/** The store of an open note, and what its editor says and does. */
const openNote = (text: string) =>
  createRoot((dispose) => {
    const head = createNoteHead({
      notebookId: "book01",
      data: () => noteHeadOf(text),
      locale: () => "en",
      timeZone: "UTC",
      now: "2026-10-01T00:00:00.000Z",
      me: "user01",
      live: true,
      writes: () => true,
    });
    const taken: number[] = [];
    const onToggle = (event: Event) => {
      event.preventDefault();
      taken.push((event as CustomEvent<TaskToggleEventDetail>).detail.index);
    };
    return {
      head,
      taken,
      says: (now: string, writable: boolean | null) => {
        if (writable) window.addEventListener(TASK_TOGGLE_EVENT, onToggle);
        window.dispatchEvent(new CustomEvent<NoteHeadEventDetail>(NOTE_HEAD_EVENT, { detail: detailOf(now, writable) }));
      },
      close: () => {
        window.removeEventListener(TASK_TOGGLE_EVENT, onToggle);
        dispose();
      },
    };
  });
const done = (note: ReturnType<typeof openNote>) => note.head.tasks().map((task) => task.done);

test("a task checked before the editor can write shows at once and is checked in the text where it stands by then", async () => {
  const note = openNote("- [ ] Tents\n- [ ] Lanterns\n- [ ] Lanterns");
  await Promise.resolve();
  try {
    note.head.toggleTask(2);
    expect(done(note)).toEqual([false, false, true]);
    note.says("- [ ] Map\n- [ ] Tents\n- [ ] Lanterns\n- [ ] Lanterns", null);
    expect(done(note)).toEqual([false, false, false, true]);
    expect(note.taken).toEqual([]);
    note.says("- [ ] Tents\n- [ ] Lanterns\n- [ ] Lanterns", true);
    expect(note.taken).toEqual([2]);
    expect(told()).toBe(0);
  } finally {
    note.close();
  }
});

test("a task somebody else checked meanwhile stays checked", async () => {
  const note = openNote("- [ ] Tents");
  await Promise.resolve();
  try {
    note.head.toggleTask(0);
    note.says("- [x] Tents", true);
    expect(note.taken).toEqual([]);
    expect(done(note)).toEqual([true]);
    expect(told()).toBe(0);
  } finally {
    note.close();
  }
});

test("a press the text has no place for any more says so, and the box shows the text", async () => {
  for (const [now, writable] of [
    ["- [ ] Four tents", true],
    ["- [ ] Tents\n- [ ] Tents", true],
    ["- [ ] Tents", false],
  ] as const) {
    // the same words again would only renew the toast that is still open
    toast.dismissAll();
    const before = told();
    const note = openNote("- [ ] Tents");
    await Promise.resolve();
    try {
      note.head.toggleTask(0);
      note.says(now, writable);
      expect(note.taken).toEqual([]);
      expect(done(note)).not.toContain(true);
      expect(told()).toBeGreaterThan(before);
    } finally {
      note.close();
    }
  }
});

test("a file or a heading asked for before the editor is there is shown once it is, the last one only", async () => {
  const note = openNote("# Plan");
  const seen: string[] = [];
  const onPlace = (event: Event) => {
    event.preventDefault();
    seen.push(`${event.type === TOC_SCROLL_EVENT ? "heading" : "file"} ${(event as CustomEvent<ShowFileEventDetail>).detail.id}`);
  };
  try {
    note.head.showFile("File01");
    note.head.openHeading("site");
    // The editor speaks first and listens in the same turn.
    note.says("# Plan", null);
    for (const type of [TOC_SCROLL_EVENT, SHOW_FILE_EVENT]) window.addEventListener(type, onPlace);
    await Promise.resolve();
    expect(seen).toEqual(["heading site"]);
    note.says("# Plan", true);
    await Promise.resolve();
    expect(seen).toEqual(["heading site"]);
    note.head.showFile("File01");
    expect(seen).toEqual(["heading site", "file File01"]);
  } finally {
    for (const type of [TOC_SCROLL_EVENT, SHOW_FILE_EVENT]) window.removeEventListener(type, onPlace);
    note.close();
  }
});

test("the headings follow the text of the editor, and each keeps its key", async () => {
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
      writes: () => true,
    }),
  }));
  await Promise.resolve();
  const write = (markdown: string) =>
    window.dispatchEvent(new CustomEvent<NoteHeadEventDetail>(NOTE_HEAD_EVENT, { detail: detailOf(markdown, null) }));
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
      writes: () => true,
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
