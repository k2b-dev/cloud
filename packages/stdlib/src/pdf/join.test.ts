import { describe, expect, test } from "bun:test";
import { PDFContext, PDFDict, PDFNull, PDFNumber, type PDFObject } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { open } from "./engine";
import { checkFrame } from "./frame";
import { type Built, Join } from "./join";
import { name, Pace } from "./source";

/**
 * What holds even if a step in front of it forgets something. No file reaches these rules today, so `append` cannot show them.
 */
const built = (join: Join, entries: Record<string, (out: PDFContext) => PDFObject>): Built => {
  const out = PDFContext.create();
  out.largestObjectNumber = join.out.largestObjectNumber;
  const [catalog, tree, page] = [PDFDict.withContext(out), PDFDict.withContext(out), PDFDict.withContext(out)];
  if (!join.parts.has("Catalog")) join.parts.set("Catalog", out.nextRef());
  const [level, ref] = [out.register(tree), out.register(page)];
  page.set(name("Type"), name("Page"));
  page.set(name("Parent"), level);
  tree.set(name("Type"), name("Pages"));
  tree.set(name("Kids"), out.obj([ref]));
  tree.set(name("Count"), PDFNumber.of(1));
  for (const [key, write] of Object.entries(entries)) catalog.set(name(key), write(out));
  return {
    out,
    catalog,
    pages: [ref],
    tree: level,
    levels: new Set([level]),
    dicts: new Set([tree, page]),
    hasLayers: false,
    hasRules: false,
  };
};
const check = async (join: Join) => {
  const draft = new Draft("any");
  draft.page();
  const { source } = await open(draft.build(), { maxBytes: 1e6, maxPages: 9 });
  const root = join.finish();
  return checkFrame(join.out, { root, pages: join.pages, levels: join.levels, isJoined: true }, source, new Pace());
};

describe("what the result has from the first file only", () => {
  test("a later file gets a notice for each entry that is still there", () => {
    const lost: [number, string][] = [];
    const join = new Join((document, entry) => lost.push([document, entry]));
    const entries = {
      Lang: (out: PDFContext) => out.register(out.obj({})),
      "A#42": () => PDFNumber.of(1),
      Nothing: () => PDFNull,
      Names: (out: PDFContext) => out.obj({ JavaScript: {}, Dests: {} }),
    };
    join.add(0, built(join, entries));
    expect(lost).toEqual([]);
    join.add(1, built(join, entries));
    expect(lost).toEqual([
      [1, "Lang"],
      [1, "AB"],
      [1, "Names.JavaScript"],
    ]);
  });
});

describe("a reference to something that stayed behind", () => {
  test("ends the call", async () => {
    const join = new Join(() => {});
    join.add(0, built(join, { Example: (out) => out.nextRef() }));
    expect(check(join)).rejects.toMatchObject({ code: "DAMAGED" });
  });
  test("may lead to a part that no file has any more", async () => {
    const join = new Join(() => {});
    const add = (out: PDFContext) => {
      const ref = out.nextRef();
      join.parts.set("Outlines", ref);
      return ref;
    };
    join.add(0, built(join, { Example: add }));
    expect((await check(join)).size).toBeGreaterThan(0);
  });
});
