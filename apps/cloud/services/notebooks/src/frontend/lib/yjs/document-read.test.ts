import { afterEach, expect, spyOn, test } from "bun:test";
import { readDocument, readDocumentAhead } from "./document-read";

const note = { notebookId: "book01", noteId: "note01", userId: "0193f0a0-0000-7000-8000-000000000001" };
const asked: string[] = [];
let answer = () => Promise.resolve(Response.json({ generation: "0" }));
const fetched = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    (input: RequestInfo | URL) => {
      asked.push(String(input instanceof Request ? input.url : input));
      return answer();
    },
    { preconnect: () => {} },
  ),
);
afterEach(() => {
  asked.length = 0;
  answer = () => Promise.resolve(Response.json({ generation: "0" }));
});
const signal = () => new AbortController().signal;

test("the editor's first read takes the answer asked ahead, once", async () => {
  readDocumentAhead(note);
  expect((await readDocument(note, undefined, signal())).ok).toBe(true);
  expect(asked).toHaveLength(1);
  // The read after the device's own copy was opened asks the server again.
  await readDocument(note, "0", signal());
  await readDocument(note, undefined, signal());
  expect(asked).toHaveLength(3);
});

test("another note, another person and a failed answer are asked for anew", async () => {
  readDocumentAhead(note);
  await readDocument({ ...note, noteId: "note02" }, undefined, signal());
  readDocumentAhead(note);
  await readDocument({ ...note, userId: "0193f0a0-0000-7000-8000-000000000002" }, undefined, signal());
  expect(asked).toHaveLength(4);
  for (const failure of [() => Promise.resolve(new Response(null, { status: 503 })), () => Promise.reject(new TypeError("offline"))]) {
    answer = failure;
    readDocumentAhead(note);
    answer = () => Promise.resolve(Response.json({ generation: "1" }));
    expect(await (await readDocument(note, undefined, signal())).json()).toMatchObject({ generation: "1" });
  }
  fetched.mockRestore();
});
