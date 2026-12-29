import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { ACTS, acting, SPOTS } from "../../test/pdf/acts";
import { compareJoined } from "../../test/pdf/walk";
import { type PdfAppendNotice, pdf } from ".";

setDefaultTimeout(120_000);

/**
 * The error class: an action looks something up in the document around it, and in the result it finds something of another file. So
 * this goes through every kind of action in every place. Its target is in its own file or not, and the other file always has
 * something with the same name. `compareJoined` asks what the action finds in its file and in the result.
 */
const append = async (files: Uint8Array[]) => {
  const result = await pdf.append(files);
  if (!result.ok) throw new Error(`${result.error.code} ${result.error.document}: ${result.error.message}`);
  const { bytes, notices } = result.data;
  return { notices, problems: await compareJoined(files, bytes, notices) };
};
const told = (notices: readonly PdfAppendNotice[], document: number, code: string, entry?: string) =>
  notices.some(
    (notice) => notice.document === document && notice.code === code && (!entry || ("entry" in notice && notice.entry === entry)),
  );
const [other, otherWithForm] = [acting("other"), acting("other", { form: true })];

describe("every action finds what it found in its own file, or goes with a notice", () => {
  for (const act of ACTS)
    test(act.kind, async () => {
      const wrong: string[] = [];
      for (const [spot, entry] of Object.entries(SPOTS))
        for (const has of act.idle ? [true, false] : [true])
          for (const isDirect of ["link", "bookmark"].includes(spot) || entry ? [true, false] : [true])
            for (const place of ["first", "middle", "last"]) {
              const isLater = place !== "first";
              // Only the first file can have fields.
              if (isLater && spot === "events of a field") continue;
              const file = acting("own", { act, spot, has, isDirect, form: !isLater });
              const files = { first: [file, other], middle: [otherWithForm, file, other], last: [otherWithForm, file] }[place]!;
              const what = `${spot}, ${has ? "with" : "without"} its target, ${isDirect ? "direct" : "by reference"}, ${place}`;
              const { notices, problems } = await append(files);
              wrong.push(...problems.map((problem) => `${what}: ${problem}`));
              const at = isLater ? 1 : 0;
              const outcome = (isLater && act.later) || (has ? act.alone : act.idle);
              // What a document has once goes with one notice, whatever the action does.
              const goes =
                isLater && entry
                  ? told(notices, at, "document_entry_removed", entry)
                  : told(notices, at, spot === "bookmark" ? "bookmarks_removed" : "links_removed");
              if (goes !== (outcome === "goes" || (isLater && entry !== undefined))) wrong.push(`${what}: ${goes ? "goes" : "stays"}`);
            }
      expect(wrong).toEqual([]);
    });
});

test("the comparison sees an action that leads to the same thing in another file", async () => {
  const name = (text: string) => PDFName.of(text);
  const same: string[] = [];
  for (const act of ACTS.filter(({ alone, later }) => alone === "stays" && !later)) {
    const files = [acting("one", { act }), acting("two", { act })];
    const joined = await pdf.append(files);
    if (!joined.ok) throw new Error(joined.error.message);
    const document = await PDFDocument.load(joined.data.bytes, { updateMetadata: false });
    const [own, other] = [0, 2].map((page) => {
      const [link] = document.getPages()[page]!.node.lookup(name("Annots"), PDFArray).asArray();
      return document.context.lookup(link, PDFDict).lookup(name("A"), PDFDict);
    }) as [PDFDict, PDFDict];
    if (String(own) === String(other)) {
      same.push(act.kind);
      continue;
    }
    for (const [key, value] of other.entries()) own.set(key, value);
    const problems = await compareJoined(files, await document.save({ useObjectStreams: false }), joined.data.notices);
    expect({ kind: act.kind, isSeen: problems.length > 0 }).toEqual({ kind: act.kind, isSeen: true });
  }
  // These lead to nothing in their own file, so they are the same in both.
  expect(same).toEqual([
    "GoTo without a target",
    "GoToR",
    "GoToE in another file",
    "Launch",
    "Thread in another file",
    "URI",
    "Named NextPage",
    "Named PrevPage",
    "Named Print",
    "Named GoBack",
    "Trans",
    "JavaScript",
  ]);
});

test("only a script says the same in two files", async () => {
  const silent: string[] = [];
  for (const act of ACTS)
    for (const spot of ["events of the document", "behind a script of the document"])
      for (const files of [
        [acting("one", { act, spot }), acting("two", { act, spot })],
        [acting("one", { act, spot, has: false }), acting("two", { act, spot })],
      ]) {
        const { notices, problems } = await append(files);
        expect({ kind: act.kind, spot, problems }).toEqual({ kind: act.kind, spot, problems: [] });
        if (!told(notices, 1, "document_entry_removed", SPOTS[spot])) silent.push(`${act.kind}, ${spot}`);
      }
  expect([...new Set(silent)]).toEqual(["JavaScript, events of the document"]);
});
