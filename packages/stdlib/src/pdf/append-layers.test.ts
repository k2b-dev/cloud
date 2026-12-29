import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Draft } from "../../test/pdf/collection";
import { layerPages, PRINTED } from "../../test/pdf/joinable";
import { CONTENTS, inside, LISTS, layered, PLACES, readLayers, VIEWS } from "../../test/pdf/layers";
import { readPdfjs } from "../../test/pdf/readers";
import { pdf } from ".";

setDefaultTimeout(120_000);

/**
 * The error class: viewers hide layers only in a document with a view and a layer in its list, and a file can come from one kind of
 * document into the other. So this goes through every list, view and kind of content, beside a file with layers and one without. Each
 * page shows the same as alone, or the call refuses the file.
 */
const others = {
  "a file with layers": layered("L M", "/OFF [M]", "M", "other"),
  "a file without layers": layered(undefined, undefined, "<< /Type /Example >>", "plain"),
};
const [listed, plain] = Object.values(others) as [Uint8Array, Uint8Array];
const NEIGHBORS: Record<string, readonly [front: Uint8Array[], behind: Uint8Array[]]> = {
  "in front of a file with layers": [[], [listed]],
  "behind a file with layers": [[listed], []],
  "in front of a file without": [[], [plain]],
  "behind a file without": [[plain], []],
  "between both": [[plain], [listed]],
};
const known = new Map<Uint8Array, ReturnType<typeof readLayers>>();
const read = (bytes: Uint8Array) => {
  const found = known.get(bytes) ?? readLayers(bytes);
  known.set(bytes, found);
  return found;
};

describe("the layers of a file show the same as alone, or the file is refused", () => {
  for (const [list, layers] of Object.entries(LISTS))
    for (const [view, settings] of Object.entries(VIEWS))
      test(`${list}, ${view}`, async () => {
        const wrong: string[] = [];
        // No function takes a file whose view names a layer that is not in the list.
        const isOutside = settings?.includes("L") && !layers?.includes("L");
        for (const [content, { belongs, isPlain }] of Object.entries(CONTENTS)) {
          const own = layered(layers, settings, belongs);
          for (const [place, [front, behind]] of Object.entries(NEIGHBORS)) {
            const files = [...front, own, ...behind];
            const result = await pdf.append(files);
            if (!result.ok) {
              const { code, document } = result.error;
              if (code !== "UNSUPPORTED" || document !== front.length) wrong.push(`${content}, ${place}: ${code} for ${document}`);
              // Programs write such files. In a list with something else, viewers do not agree which layers are off.
              if (isPlain && !isOutside && (!layers?.match(/null|N/) || !settings)) wrong.push(`${content}, ${place}: refused`);
              continue;
            }
            const { bytes, notices } = result.data;
            const [before, after] = [(await Promise.all(files.map(read))).flat(), await readLayers(bytes)];
            const [was, is] = [before, after].map((pages) => JSON.stringify(pages.map(({ isShown }) => isShown)));
            if (was !== is) wrong.push(`${content}, ${place}: ${was} became ${is}`);
            for (const [at, { switches }] of before.entries()) {
              const isTold = notices.some((notice) => notice.code === "links_removed" && notice.document === at);
              if (after[at]!.switches ? !switches : switches && !isTold) wrong.push(`${content}, ${place}: the link of page ${at + 1}`);
            }
          }
        }
        expect(wrong).toEqual([]);
      });
});

const unsupported = (document: number) => ({ ok: false, error: { code: "UNSUPPORTED", document } });
for (const [title, place] of Object.entries(PLACES))
  test(`a group that nothing but the content of ${title} names`, async () => {
    const own = inside(place);
    expect(await pdf.append([listed, own])).toMatchObject(unsupported(1));
    expect(await pdf.append([own, listed])).toMatchObject(unsupported(0));
    expect(await pdf.append([own, plain])).toMatchObject({ ok: true });
  });

test("a group that names something else stays if no file hides layers", async () => {
  const own = layered(undefined, undefined, "<< /Type /OCMD /OCGs [L N] >>");
  expect(await pdf.append([own, plain])).toMatchObject({ ok: true });
});
test("the result lists a layer that only a group or a rule names", async () => {
  for (const words of ["/OCGs [U]", "/VE [/And U]"]) {
    const result = await pdf.append([layered(undefined, undefined, `<< /Type /OCMD ${words} >>`), listed]);
    if (!result.ok) throw new Error(result.error.message);
    expect((await readPdfjs(result.data.bytes)).layers).toMatchObject({ "U of own": true, "M of other": false });
  }
});
test("a rule whose parts name each other again and again takes no time", async () => {
  const draft = new Draft("again");
  let rule = `[/And ${draft.pdf.add("<< /Type /OCG /Name (L) >>")} 0 R]`;
  for (let level = 0; level < 30; level++) {
    const ref = `${draft.pdf.add(rule)} 0 R`;
    rule = `[/And ${ref} ${ref}]`;
  }
  const page = draft.pdf.objects[draft.page({ content: "/OC /Own BDC 0 0 9 9 re f EMC" })]!;
  page.body = page.body.replace("/Resources <<", `/Resources << /Properties << /Own << /Type /OCMD /VE ${rule} >> >>`);
  expect(await pdf.append([listed, draft.build("")])).toMatchObject({ ok: true });
});

/** pdf.js shows these in the same way, but other viewers do not. */
describe("viewers do not agree", () => {
  const gap = (title: string, view: (groups: readonly string[]) => string, usage = "") =>
    layerPages(title, (groups) => `/OCProperties << /OCGs [null ${groups.join(" ")}] /D << ${view(groups)} >> >>`, { usage });
  test("a list with something else in it, and a layer that is off", async () => {
    for (const own of [
      gap("off", ([, layer]) => `/OFF [${layer}]`),
      gap("all off", () => "/BaseState /OFF"),
      gap("use", () => "", PRINTED),
      gap("paper", () => "", "/Usage << /Print << /PrintState /OFF >> >>"),
    ]) {
      expect(await pdf.append([own, plain])).toMatchObject(unsupported(0));
      expect(await pdf.append([listed, own])).toMatchObject(unsupported(1));
    }
    expect(await pdf.append([gap("on", () => ""), listed])).toMatchObject({
      ok: true,
      data: { notices: [{ code: "document_entry_removed", document: 0, entry: "OCProperties.OCGs" }] },
    });
  });
  test("a rule that some viewers do not read", async () => {
    for (const words of ["/VE [/Or]", "/VE L", "/OCGs [] /VE [/And L]"]) {
      const own = layered(undefined, undefined, `<< /Type /OCMD ${words} >>`);
      expect([words, await pdf.append([listed, own])]).toMatchObject([words, unsupported(1)]);
      expect([words, await pdf.append([own, plain])]).toMatchObject([words, { ok: true }]);
    }
  });
  test("a rule in very many levels", async () => {
    const rule = (levels: number) => `<< /Type /OCMD /VE ${"[/And ".repeat(levels)}L${"]".repeat(levels)} >>`;
    expect(await pdf.append([listed, layered(undefined, undefined, rule(5))])).toMatchObject({ ok: true });
    expect(await pdf.append([listed, layered(undefined, undefined, rule(40))])).toMatchObject(unsupported(1));
  });
  test("an empty list beside a file without one", async () => {
    const [empty, own] = [layered("", "", "<< /Type /Example >>"), layered(undefined, undefined, "<< /Type /OCMD /OCGs [] >>")];
    expect(await pdf.append([empty, own])).toMatchObject(unsupported(1));
  });
});
