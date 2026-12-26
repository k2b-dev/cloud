import { expect, test } from "bun:test";
import { type SharedTextSyncEvent, toBase64 } from "@k2b/cloud/shared-text";
import * as Y from "yjs";
import { draftEditableContentInputSchema } from "../contracts";
import { createDraftDocument, DRAFT_BODY, writeLocalDraftHeaders } from "../lib/draft-document";
import { readDraftTextChanges } from "./draft-text-trace";

const DRAFT = "00000000-0000-4000-8000-000000000001";
const AUTHOR = { kind: "user" as const, id: "00000000-0000-4000-8000-00000000000a" };
const OTHER = { kind: "user" as const, id: "00000000-0000-4000-8000-00000000000b" };
const FIRST_TAB = "00000000-0000-4000-8000-0000000000c1";
const SECOND_TAB = "00000000-0000-4000-8000-0000000000c2";
const START = Date.parse("2026-11-18T08:00:00.000Z");
const content = draftEditableContentInputSchema.parse({
  quoteSource: null,
  senderIdentityId: "Send01",
  signatureTemplateId: null,
  to: [{ address: "recipient@example.test", name: null }],
  cc: [],
  bcc: [],
  subject: "Order",
  body: "Good morning",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
});

/** One document whose edits become the retained updates of the log, one second apart. */
const history = () => {
  const doc = createDraftDocument(content);
  const state = Y.encodeStateAsUpdate(doc);
  const text = doc.getText(DRAFT_BODY);
  const events: { cursor: string; publishedAt: Date; data: SharedTextSyncEvent }[] = [];
  const edit = (event: Partial<SharedTextSyncEvent>, change: () => void) => {
    const before = Y.encodeStateVector(doc);
    doc.transact(change);
    events.push({
      cursor: `s6t.fixture.${events.length + 1}`,
      publishedAt: new Date(START + events.length * 1_000),
      data: {
        kind: "sync",
        payload: toBase64(Y.encodeStateAsUpdate(doc, before)),
        restoreRevision: "1",
        originNodeId: "node",
        originPeerId: FIRST_TAB,
        actor: AUTHOR,
        ...event,
      },
    });
  };
  const read = async () => {
    try {
      return await readDraftTextChanges({
        draftId: DRAFT,
        state,
        generation: "1",
        author: AUTHOR,
        events: (async function* () {
          yield* events;
        })(),
      });
    } finally {
      doc.destroy();
    }
  };
  return { doc, text, edit, read };
};

test("each change names its source and whether the author, another person or the server made it", async () => {
  const { text, edit, read } = history();
  edit({ source: "typing" }, () => text.insert(12, ", Ada"));
  edit({ source: "typing" }, () => text.insert(17, "."));
  edit({ source: "typing", actor: OTHER, originPeerId: SECOND_TAB }, () => text.insert(18, " Thanks."));
  edit({ source: "replay", originPeerId: SECOND_TAB }, () => text.delete(0, 5));
  edit({ source: "page" }, () => text.insert(0, "Hello "));
  edit({ source: "undo" }, () => text.delete(0, 6));
  edit({ originPeerId: SECOND_TAB }, () => text.insert(0, "x"));
  edit({ originPeerId: null, actor: undefined }, () => text.delete(0, 1));

  const changes = await read();

  expect(changes.map(({ source, by, updates, before, after }) => [source, by, updates, before, after])).toEqual([
    ["typing", "author", 2, 12, 18],
    ["typing", "other", 1, 18, 26],
    ["replay", "author", 1, 26, 21],
    ["page", "author", 1, 21, 27],
    ["undo", "author", 1, 27, 21],
    ["unknown", "author", 1, 21, 22],
    ["server", "system", 1, 22, 21],
  ]);
  expect(changes[0]).toEqual({
    source: "typing",
    by: "author",
    actorId: AUTHOR.id,
    connectionId: FIRST_TAB,
    firstAt: "2026-11-18T08:00:00.000Z",
    lastAt: "2026-11-18T08:00:01.000Z",
    updates: 2,
    inserted: 6,
    deleted: 0,
    before: 12,
    after: 18,
    emptied: false,
  });
  expect(changes.some((change) => change.emptied)).toBe(false);
});

test("the one update that empties the text stands alone, even between other changes of the same tab", async () => {
  const { text, edit, read } = history();
  edit({ source: "typing" }, () => text.insert(12, "!"));
  edit({ source: "typing" }, () => text.delete(0, text.length));
  edit({ source: "typing" }, () => text.insert(0, "New"));

  const changes = await read();

  expect(changes.map(({ before, after, deleted, emptied }) => ({ before, after, deleted, emptied }))).toEqual([
    { before: 12, after: 13, deleted: 0, emptied: false },
    { before: 13, after: 0, deleted: 13, emptied: true },
    { before: 0, after: 3, deleted: 0, emptied: false },
  ]);
});

test("a text of which only blank lines remain counts as emptied; clearing blank lines does not", async () => {
  const { text, edit, read } = history();
  edit({ source: "typing" }, () => {
    text.delete(0, text.length);
    text.insert(0, "\n\n");
  });
  edit({ source: "typing" }, () => text.delete(0, 2));

  expect((await read()).map((change) => change.emptied)).toEqual([true, false]);
});

test("a change of the subject or the recipients is no change of the text", async () => {
  const { doc, edit, read } = history();
  edit({ source: "page" }, () => writeLocalDraftHeaders(doc, content, { ...content, subject: "Order 2" }));

  expect(await read()).toEqual([]);
});

test("the entry holds lengths, never the text or a part of it", async () => {
  const { text, edit, read } = history();
  edit({ source: "typing" }, () => text.insert(12, " confidential"));
  edit({ source: "typing" }, () => text.delete(0, text.length));

  const written = JSON.stringify(await read());

  for (const word of ["Good", "morning", "confidential", content.subject, "recipient"]) expect(written).not.toContain(word);
});
