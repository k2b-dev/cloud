import { expect, test } from "bun:test";
import {
  confirmComposerSave,
  editComposerSession,
  newComposerSession,
  observeComposerRevision,
  sameComposerSubmission,
} from "./composer-session";

test("a remote refresh cannot lend its revision to old local text", () => {
  const session = newComposerSession(4);
  editComposerSession(session);
  expect(observeComposerRevision(session, 5)).toBe("conflict");
  expect(session.baseRevision).toBe(4);
  expect(session.conflict).toBe(true);
});
test("own save confirms a base without erasing edits made in flight", () => {
  const session = newComposerSession(4);
  editComposerSession(session);
  const generation = session.editGeneration;
  session.saving = true;
  editComposerSession(session);
  expect(observeComposerRevision(session, 5)).toBe("keep");
  confirmComposerSave(session, 5, generation);
  session.saving = false;
  expect(session.baseRevision).toBe(5);
  expect(session.dirty).toBe(true);
  expect(observeComposerRevision(session, 6)).toBe("conflict");
});
test("clean local content can adopt a newer saved draft but never an older response", () => {
  const session = newComposerSession(4);
  expect(observeComposerRevision(session, 5)).toBe("hydrate");
  expect(observeComposerRevision(session, 4)).toBe("keep");
  expect(session.baseRevision).toBe(5);
});
test("the same text on both sides is no conflict, and an empty field takes the newer text", () => {
  const same = newComposerSession(4);
  editComposerSession(same);
  expect(observeComposerRevision(same, 5, () => "same")).toBe("keep");
  expect(same).toMatchObject({ baseRevision: 5, conflict: false });
  const empty = newComposerSession(4);
  editComposerSession(empty);
  expect(observeComposerRevision(empty, 5, () => "replace")).toBe("hydrate");
  expect(empty).toMatchObject({ baseRevision: 5, conflict: false });
});
test("a field whose text waits as a message takes no newer text, also when it is empty", () => {
  const session = newComposerSession(4);
  editComposerSession(session);
  session.waiting = true;
  expect(observeComposerRevision(session, 5, () => "replace")).toBe("conflict");
  expect(session).toMatchObject({ baseRevision: 4, conflict: true });
  // The page's own save is no newer text.
  const own = newComposerSession(4);
  editComposerSession(own);
  own.waiting = true;
  confirmComposerSave(own, 5, own.editGeneration);
  expect(observeComposerRevision(own, 5, () => "replace")).toBe("keep");
});

test("accepted submission recognizes restored content without discarding newer text or replacement files", () => {
  const file = new File(["original"], "note.txt");
  const sent = { message: "Sent text", files: [file], model: { id: "standard" } };
  expect(sameComposerSubmission({ message: "Sent text", files: [file] }, sent)).toBe(true);
  expect(sameComposerSubmission({ ...sent, message: "Sent text\nNew text" }, sent)).toBe(false);
  expect(sameComposerSubmission({ ...sent, files: [new File(["other"], "note.txt")] }, sent)).toBe(false);
  expect(sameComposerSubmission({ message: "Sent text" }, sent)).toBe(false);
});

test("the first text pins the current view until cleared, never silently attaching a new one", async () => {
  const { editDraftView } = await import("./composer-session");
  const draft = newComposerSession();
  const here = (id: string) => ({
    v: 1 as const,
    seq: 7,
    pageId: "11111111-1111-4111-8111-111111111111",
    app: "mail",
    scope: { type: "mail.mailbox", id: "Box001" },
    open: [{ type: "mail.conversation", id }],
  });
  editDraftView(draft, " ", here("A"));
  expect(draft.view).toBeUndefined();
  editDraftView(draft, "Reply", here("A"));
  editDraftView(draft, "Reply to this", here("B"));
  expect(draft.view).toEqual({ app: "mail", scope: here("A").scope, open: here("A").open });
  draft.view = null;
  editDraftView(draft, "Please reply", here("B"));
  expect(draft.view).toBeNull();
  editDraftView(draft, "", here("B"));
  editDraftView(draft, "Next", here("B"));
  expect(draft.view).toMatchObject({ open: here("B").open });
  editDraftView(draft, "", null);
  editDraftView(draft, "New", null);
  editDraftView(draft, "New question", here("C"));
  expect(draft.view).toBeNull();
});
