import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { isServer } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { ConversationComment } from "../../service/collaboration";

const now = "2026-11-12T10:00:00.000Z";
const note = (overrides: Partial<ConversationComment> = {}): ConversationComment => ({
  id: "Note01",
  conversationId: "Conv01",
  body: "I call the workshop",
  author: { kind: "user", id: "Usr001", displayName: "Jule Berg", avatarHash: null },
  referencedMessageId: null,
  revision: 1,
  canEdit: true,
  canDelete: true,
  editedAt: null,
  deletedAt: null,
  createdAt: now,
  updatedAt: now,
  ...overrides,
});

if (isServer) test.skip("runs in the dedicated browser-conditions test process", () => {});
else {
  const originalFetch = globalThis.fetch;
  let dom: DomTestHarness;
  let dispose = () => {};
  beforeEach(() => {
    dom = createDomTestHarness();
  });
  afterEach(async () => {
    dispose();
    globalThis.fetch = originalFetch;
    await dom.cleanup();
  });

  /** The notes over a store that is updated in place, as the mailbox workspace keeps its data. */
  const start = async () => {
    const { createMailConversationNotes } = await import("./mail-conversation-notes");
    return createRoot((stop) => {
      dispose = stop;
      const [data, setData] = createStore({ comments: [note()] });
      const notes = createMailConversationNotes({
        mailboxId: () => "Box001",
        conversationId: () => "Conv01",
        comments: () => data.comments,
        cursor: () => null,
      });
      return { notes, update: (comments: ConversationComment[]) => setData(reconcile({ comments })) };
    });
  };

  test("a live update brings new and changed notes, and a note being edited keeps the revision it started from", async () => {
    const { notes, update } = await start();
    const editing = notes.notes()[0]!;
    update([note({ revision: 2, body: "I called the workshop" }), note({ id: "Note02", body: "They deliver on Friday" })]);
    expect(notes.notes().map(({ id, revision, body }) => [id, revision, body])).toEqual([
      ["Note01", 2, "I called the workshop"],
      ["Note02", 1, "They deliver on Friday"],
    ]);
    expect([editing.revision, editing.body]).toEqual([1, "I call the workshop"]);
  });

  test("a failed save speaks up by itself once the editor that would show it is gone", async () => {
    globalThis.fetch = Object.assign(async () => Response.json({ message: "The server is busy." }, { status: 503 }), {
      preconnect: originalFetch.preconnect,
    });
    const { notes } = await start();
    const said = () => dom.document.body.textContent?.includes("The server is busy.") ?? false;
    expect(await notes.saveInline(notes.notes()[0]!, "Changed", () => true)).toBe(false);
    await Bun.sleep(20);
    expect(said()).toBe(false);
    expect(await notes.saveInline(notes.notes()[0]!, "Changed", () => false)).toBe(false);
    // Bounded by the test's own timeout.
    while (!said()) await Bun.sleep(5);
  });
}
