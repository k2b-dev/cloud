import { expect, test } from "bun:test";
import {
  confirmComposerSave,
  editComposerSession,
  holdComposerText,
  newComposerSession,
  observeComposerRevision,
  sameComposerSubmission,
  takeComposerText,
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
test("a text that was taken before its turn never goes out with the version of another device", () => {
  const session = newComposerSession(4);
  editComposerSession(session);
  const take = holdComposerText(session, { message: "Send this" });
  expect(observeComposerRevision(session, 5, () => "replace")).toBe("conflict");
  expect(session).toMatchObject({ baseRevision: 4, conflict: true });
  expect(take()).toBeNull();
});
test("a text that was taken before its turn goes on from the page's own save, and later edits stay unsaved", () => {
  const session = newComposerSession(4);
  editComposerSession(session);
  const take = holdComposerText(session, { message: "Send this" });
  editComposerSession(session);
  confirmComposerSave(session, 5, session.editGeneration);
  expect(observeComposerRevision(session, 5, () => "replace")).toBe("keep");
  const taken = take()!;
  expect(taken.input).toEqual({ message: "Send this", expectedDraftRevision: 5 });
  confirmComposerSave(session, 6, taken.generation);
  expect(session).toMatchObject({ baseRevision: 6, dirty: true });
});
test("while one of two taken texts still waits, no other version comes in", () => {
  const session = newComposerSession(4);
  const first = holdComposerText(session, {});
  const second = holdComposerText(session, {});
  expect(first()).not.toBeNull();
  expect(observeComposerRevision(session, 5, () => "replace")).toBe("conflict");
  expect(second()).toBeNull();
});
test("a field in its turn gives its text with the version it is based on, and nothing while two versions are open", () => {
  const session = newComposerSession(4);
  editComposerSession(session);
  expect(takeComposerText(session, { message: "Text" })).toEqual({
    input: { message: "Text", expectedDraftRevision: 4 },
    generation: session.editGeneration,
  });
  observeComposerRevision(session, 5);
  expect(takeComposerText(session, { message: "Text" })).toBeNull();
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
