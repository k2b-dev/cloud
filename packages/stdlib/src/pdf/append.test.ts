import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { ACTIONS, Draft, protectedFiles, readable, withAction } from "../../test/pdf/collection";
import {
  comments,
  everything,
  layerPages,
  MEMBERSHIPS,
  PRINTED,
  REVERSED,
  reviewed,
  reviewedJoined,
  STARTS,
  small,
} from "../../test/pdf/joinable";
import { drawPoppler, hasPoppler } from "../../test/pdf/poppler";
import { readPdfjs } from "../../test/pdf/readers";
import { type PdfAppendError, type PdfAppendedFile, type PdfAppendResult, pdf } from ".";

// `append-collection.test.ts` runs `append` on every file of the collection.
setDefaultTimeout(60_000);

const data = (result: PdfAppendResult): PdfAppendedFile => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const refused = (result: PdfAppendResult): PdfAppendError => {
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
};
const files = new Map(readable().map((sample) => [sample.name, sample.bytes]));
const file = (name: string) => files.get(name)!;
const plain = (title: string, pages = 1) => {
  const draft = new Draft(title);
  for (let page = 0; page < pages; page++) draft.page();
  return draft.build();
};
const removed = (document: number, ...entries: string[]) =>
  entries.map((entry) => ({ document, code: "document_entry_removed" as const, entry }));
const TAGS = { code: "document_entry_removed" as const, entry: "StructTreeRoot" };

const name = (text: string) => PDFName.of(text);
/** The result as the library reads it. */
const open = async (bytes: Uint8Array) => {
  const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const { catalog, context } = document;
  const get = (value: unknown) => (value instanceof PDFRef ? context.lookup(value) : value);
  const at = (...keys: string[]) =>
    keys.reduce<unknown>((from, key) => (from instanceof PDFDict ? get(from.get(name(key))) : undefined), catalog);
  const list = (value: unknown) => (value instanceof PDFArray ? value.asArray().map(get) : []);
  const text = (value: unknown) => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined);
  const pages = document.getPages().map((page) => page.ref);
  /** Named places with the position of their page. */
  const places = () => {
    const items = (at("Names", "Dests") as PDFDict | undefined)?.lookup(name("Names"), PDFArray).asArray() ?? [];
    return Object.fromEntries(
      items.flatMap((key, index) =>
        index % 2 === 0 ? [[text(key), pages.indexOf((get(items[index + 1]) as PDFArray).get(0) as PDFRef) + 1]] : [],
      ),
    );
  };
  return { at, list, text, get, places, context, catalog };
};
/** Everything that the file holds, unpacked. */
const contents = (bytes: Uint8Array) => {
  const found = Buffer.from(bytes).toString("latin1");
  let all = found;
  for (const { index } of found.matchAll(/stream\r?\n/g)) {
    try {
      all += inflateSync(bytes.subarray(found.indexOf("\n", index) + 1), { finishFlush: 2 }).toString("latin1");
    } catch {
      // not packed
    }
  }
  return all;
};

describe("one file", () => {
  test("stays as it is, like every file whose pages all stay", async () => {
    for (const { name, bytes } of readable()) {
      const info = await pdf.inspect(bytes);
      if (!info.ok || info.data.protection === "password") throw new Error(name);
      const same = await pdf.reorderPages(
        bytes,
        info.data.pages.map((page) => page.number),
      );
      if (!same.ok) throw new Error(name);
      const { bytes: result, notices } = data(await pdf.append([bytes]));
      expect([name, Buffer.from(result).equals(same.data.bytes)]).toEqual([name, true]);
      expect(notices).toEqual(same.data.notices.map((notice) => ({ document: 0, ...notice })));
    }
  });
});

describe("two files with the same names for different things", () => {
  const [one, two] = [everything("first"), everything("other one")];
  test("each entry that a document has once comes from the first file, and notices name the others", async () => {
    const { bytes, notices } = data(await pdf.append([one, two]));
    const { at, text } = await open(bytes);
    expect(text(at("Lang"))).toBe("de");
    expect([at("PageLayout"), at("ViewerPreferences", "Duplex")]).toEqual([name("OneColumn"), name("Simplex")]);
    expect((await PDFDocument.load(bytes, { updateMetadata: false })).getTitle()).toBe("first");
    const gone = ["PieceInfo", "Threads"];
    expect(notices.filter(({ document }) => document === 0)).toEqual(expect.arrayContaining(removed(0, ...gone)));
    expect(notices.filter(({ document }) => document === 0)).toHaveLength(gone.length);
    const once = ["Metadata", "OpenAction", "AA", "OutputIntents", "Names.JavaScript", "Trailer.Info", "OCProperties.D.Name"];
    expect(notices.filter(({ document }) => document === 1)).toEqual(expect.arrayContaining(removed(1, ...gone, ...once)));
    expect(notices.filter(({ document }) => document === undefined)).toEqual([TAGS]);
    const all = contents(bytes);
    for (const words of ["closing of", "start of", "author of"]) {
      expect(all).toContain(`${words} first`);
      expect(all).not.toContain(`${words} other one`);
    }
  });
  test("what says the same in both files needs no notice", async () => {
    const { notices } = data(await pdf.append([one, everything("other")]));
    const entries = notices.flatMap((notice) => (notice.document === 1 && "entry" in notice ? [notice.entry] : []));
    for (const entry of ["Lang", "PageLayout", "PageMode", "ViewerPreferences"]) expect(entries).not.toContain(entry);
  });
  test("named places, attached files, bookmarks, labels and layers of both stay", async () => {
    const { bytes } = data(await pdf.append([one, two]));
    const { places, at, list, text } = await open(bytes);
    expect(places()).toEqual({ place: 3, "place (2)": 6 });
    const read = await readPdfjs(bytes);
    expect(read.bookmarks).toEqual([
      "0 Chapter of first -> 3",
      "1 Section of first -> 3",
      "0 Chapter of other one -> 6",
      "1 Section of other one -> 6",
    ]);
    expect(read.labels).toEqual(["first i", "first ii", "5", "other one i", "other one ii", "5"]);
    expect(read.layers).toEqual({
      "shown layer of first": true,
      "hidden layer of first": false,
      "shown layer of other one": true,
      "hidden layer of other one": false,
    });
    const keys = list(at("Names", "EmbeddedFiles", "Names")).flatMap((key) => text(key) ?? []);
    expect(keys).toEqual(["data.csv", "data.csv (2)"]);
    expect(read.attachments).toHaveLength(2);
    expect(at("Outlines", "Count")).toEqual(PDFNumber.of(4));
  });
  test("each link leads to its own page and its own attached file", async () => {
    const { bytes } = data(await pdf.append([one, two, one]));
    const read = await readPdfjs(bytes);
    for (const start of [0, 3, 6]) {
      const targets = read.pages[start]!.annotations.flatMap(({ target }) => (typeof target === "number" ? [target - start] : []));
      expect(targets).toEqual([3, 3, 2, 3]);
    }
    const { list } = await open(bytes);
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const targets = document.getPages().flatMap((page) =>
      list(page.node.lookup(name("Annots"))).flatMap((item) => {
        const action = item instanceof PDFDict ? item.lookup(name("A")) : undefined;
        if (!(action instanceof PDFDict) || action.lookup(name("S")) !== name("GoToE")) return [];
        const target = action.lookup(name("T"), PDFDict);
        const key = target.lookup(name("N"));
        return [key ? (key as PDFString).decodeText() : (target.lookup(name("P")) as PDFNumber).asNumber()];
      }),
    );
    expect(targets).toEqual(["data.csv", 1, "data.csv (2)", 4, "data.csv (3)", 7]);
  });
  test("nothing of the tags is left, also not through something else", async () => {
    for (const list of [
      [one, two],
      [file("marked"), one],
      [file("tangled"), file("tagged")],
      [plain("no tags"), file("tagged")],
    ]) {
      const { bytes, notices } = data(await pdf.append(list));
      expect(notices.filter((notice) => "entry" in notice && notice.entry === "StructTreeRoot")).toEqual([TAGS]);
      const all = contents(bytes);
      for (const words of ["StructTreeRoot", "StructElem", "words in the tags", "/StructParent", "/Marked"])
        expect(all).not.toContain(words);
    }
    const { notices } = data(await pdf.append([plain("one"), plain("two")]));
    expect(notices).toEqual([]);
  });
});

describe("named places", () => {
  const withPlaces = (title: string, catalog: (page: string) => string) => {
    const draft = new Draft(title);
    const page = draft.page();
    return draft.build(catalog(`[${page} 0 R /Fit]`));
  };
  test("stand in one list, whatever list the files used", async () => {
    const old = withPlaces("old", (view) => `/Dests << /same ${view} /old ${view} >>`);
    const both = withPlaces(
      "both",
      (view) => `/Dests << /same ${view} >> /Names << /Dests << /Names [(same) << /D ${view} >> (text) ${view}] >> >>`,
    );
    const { bytes, notices } = data(await pdf.append([old, both]));
    const { at, list, text } = await open(bytes);
    expect(list(at("Names", "Dests", "Names")).flatMap((key) => text(key) ?? [])).toEqual(["old", "same", "text", "same (2)", "same (3)"]);
    expect(at("Dests")).toBeUndefined();
    expect(notices).toEqual([]);
  });
  test("one that leads nowhere does not lead into another file", async () => {
    const lost = (title: string, target: string) => {
      const draft = new Draft(title);
      draft.page({ annotations: [`<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${target} >>`] });
      return draft.build();
    };
    for (const target of [
      "/Dest (same)",
      "/Dest [1 /Fit]",
      "/A << /S /GoTo /D (same) >>",
      "/A << /S /GoToE /T << /R /C /N (data.csv) >> >>",
    ]) {
      const { bytes, notices } = data(await pdf.append([lost("lost", target), everything("other")]));
      expect([target, notices.filter(({ code }) => code === "links_removed")]).toEqual([
        target,
        [{ document: 0, code: "links_removed", count: 1 }],
      ]);
      expect((await readPdfjs(bytes)).pages[0]!.annotations.map((item) => item.target)).toEqual([undefined]);
    }
  });
});

test("empty lists of every kind", async () => {
  const empty = new Draft("empty");
  empty.page();
  const bytes = empty.build(
    "/Names << /Dests << /Names [] >> /EmbeddedFiles << /Names [] >> /JavaScript << /Names [] >> >> /Dests << >> /AF [] /Outlines << /Type /Outlines /Count 0 >> /PageLabels << /Nums [] >> /OCProperties << /OCGs [] /D << /Order [] >> >> /AcroForm << /Fields [] >> /Threads [] /PieceInfo << >>",
  );
  const other = everything("other");
  for (const [list, at] of [
    [[bytes, other], 0],
    [[other, bytes], 1],
    [[bytes, bytes], 0],
  ] as const) {
    const { bytes: result, notices } = data(await pdf.append(list));
    expect(notices.filter(({ document }) => document === at)).toEqual([]);
    const read = await readPdfjs(result);
    expect(read.pages).toHaveLength(list.includes(other) ? 4 : 2);
    expect(read.attachments).toHaveLength(list.includes(other) ? 1 : 0);
  }
});

test("an entry that nobody knows is named, even if it is empty", async () => {
  const draft = new Draft("unknown");
  draft.page();
  const { notices } = data(await pdf.append([draft.build("/Unknown << /Inner << >> >> /PieceInfo << >>"), plain("b")]));
  expect(notices).toEqual(removed(0, "Unknown"));
});

test("a relative link gets its whole address", async () => {
  const file = (title: string, base: string) => {
    const draft = new Draft(title);
    const links = ["page.html", "../up?a=1#b", "https://example.org/whole", "mailto:a@example.org", "www.example.org/x"];
    draft.page({ annotations: links.map((link) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (${link}) >> >>`) });
    return draft.build(base && `/URI << /Base (${base}) >>`);
  };
  const { bytes, notices } = data(await pdf.append([file("a", ""), file("b", "https://example.com/one/two/"), file("c", "no address")]));
  const { get, context } = await open(bytes);
  const links = context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFDict && value.get(name("Type")) === name("Page")
        ? [
            (get(value.get(name("Annots"))) as PDFArray)
              .asArray()
              .map((item) => ((get(item) as PDFDict).lookup(name("A"), PDFDict).lookup(name("URI")) as PDFString).decodeText()),
          ]
        : [],
    );
  const same = ["https://example.org/whole", "mailto:a@example.org", "www.example.org/x"];
  expect(links).toEqual([
    ["page.html", "../up?a=1#b", ...same],
    ["https://example.com/one/two/page.html", "https://example.com/one/up?a=1#b", ...same],
    ["page.html", "../up?a=1#b", ...same],
  ]);
  expect(notices).toEqual([...removed(1, "URI"), ...removed(2, "URI")]);
});

describe("forms", () => {
  test("only the first file can have one", async () => {
    const form = file("form");
    const { bytes, notices } = data(await pdf.append([form, everything("other")]));
    expect(notices.some(({ document, code }) => document === 0 && code === "document_entry_removed")).toBe(false);
    const fields = async (bytes: Uint8Array) => Object.keys((await readPdfjs(bytes)).fields).sort();
    expect(await fields(bytes)).toEqual(await fields(form));
    expect(refused(await pdf.append([plain("a"), plain("b"), form]))).toMatchObject({ code: "FORM_NOT_FIRST", status: 422, document: 2 });
    expect(refused(await pdf.append([form, plain("b"), form]))).toMatchObject({ code: "SEVERAL_FORMS", status: 422, document: 2 });
    // A page shows a field that no form lists.
    expect(refused(await pdf.append([plain("a"), file("field-unlisted")]))).toMatchObject({ code: "FORM_NOT_FIRST", document: 1 });
  });
  test("a signature of the first file", async () => {
    expect(data(await pdf.append([file("signed"), plain("b")])).notices).toContainEqual({
      document: 0,
      code: "signature_invalidated",
      field: "Signature1",
    });
  });
  test("a signature that names a part of the document", async () => {
    // The list of named places is no part that a signature can name, and the list of bookmarks is empty.
    for (const [part, entries] of [
      ["Dests", ["Sig.Data"]],
      ["Outlines", []],
    ] as const) {
      const draft = new Draft("names a part");
      const [page, places, bookmarks] = [draft.pdf.reserve(), draft.pdf.reserve(), draft.pdf.add("<< /Type /Outlines >>")];
      draft.pdf.set(places, `<< /place [${page} 0 R /Fit] >>`);
      const goal = part === "Dests" ? places : bookmarks;
      const signature = `<< /Type /Sig /Filter /Example /Contents <00> /ByteRange [0 1 2 3] /Reference [<< /Type /SigRef /TransformMethod /DocMDP /Data ${goal} 0 R >>] >>`;
      const field = draft.pdf.add(`<< /Type /Annot /Subtype /Widget /FT /Sig /T (name) /Rect [0 0 9 9] /V ${signature} >>`);
      draft.page({ annotations: [`${field} 0 R`] }, page);
      const bytes = draft.build(`/Dests ${places} 0 R /Outlines ${bookmarks} 0 R /AcroForm << /Fields [${field} 0 R] /SigFlags 1 >>`);
      const { notices } = data(await pdf.append([bytes, plain("b")]));
      expect(notices).toEqual([{ document: 0, code: "signature_invalidated", field: "name" }, ...removed(0, ...entries)]);
    }
  });
  test("an action of a later file does not reach the form of the first one", async () => {
    for (const action of [
      "/S /ResetForm",
      "/S /ResetForm /Fields [(customer)]",
      "/S /SubmitForm /F << /FS /URL /F (https://example.org) >>",
      "/S /ImportData /F (data.fdf)",
      "/S /Hide /T (customer)",
      "/S /Movie /T (customer)",
    ]) {
      const draft = new Draft("actions");
      const next = `/Next << /S /URI /URI (https://example.org/next) >>`;
      draft.page({ annotations: [`<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << ${action} ${next} >> >>`] });
      const { bytes, notices } = data(await pdf.append([file("form"), draft.build()]));
      expect([action, notices]).toEqual([action, [{ document: 1, code: "links_removed", count: 1 }]]);
      const all = contents(bytes);
      expect(all).toContain("https://example.org/next");
      expect(all).not.toMatch(/\/S \/(ResetForm|SubmitForm|ImportData|Hide|Movie)\b/);
    }
  });
  test("text comments of a later file that viewers draw with a font of the form", async () => {
    const all = comments();
    const form = all.find(({ name }) => name === "form in Courier")!;
    for (const { name, bytes, open: isOpen, form: hasForm } of all.filter((other) => other !== form)) {
      const says = async (first: Uint8Array) =>
        data(await pdf.append([first, bytes])).notices.some(({ code, document }) => code === "comment_look_changed" && document === 1);
      expect([name, await says(form.bytes), await says(plain("a"))]).toEqual([name, isOpen === true, isOpen === true && hasForm === true]);
    }
  });
});

describe("layers", () => {
  const listed = (title: string, usage = "") =>
    layerPages(title, (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] /D << /OFF [${groups[1]}] >> >>`, { usage });
  /** Files in which viewers hide nothing, whatever the layers say. */
  const open = {
    "without a list": layerPages("a", undefined),
    "without a list, only for print": layerPages("b", undefined, { usage: PRINTED }),
    "with a list alone": layerPages("d", (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] >>`, { usage: PRINTED }),
  };
  const drawn = async (bytes: Uint8Array) => (await readPdfjs(bytes)).pages.map((page) => page.drawn);
  for (const [title, bytes] of Object.entries(open)) {
    const pairs = [
      [listed("x"), bytes],
      [bytes, listed("x")],
      [bytes, bytes],
    ] as const;
    test(`${title}: every layer is on, as before`, async () => {
      for (const pair of pairs) {
        const result = data(await pdf.append(pair)).bytes;
        expect(await drawn(result)).toEqual([...(await drawn(pair[0])), ...(await drawn(pair[1]))]);
        const off = Object.entries((await readPdfjs(result)).layers).flatMap(([layer, isOn]) => (isOn ? [] : [layer]));
        expect(off).toEqual(pair[0] === pair[1] ? [] : ["x form"]);
      }
    });
    test.skipIf(!hasPoppler)(`${title}: Poppler draws the same pages`, async () => {
      for (const pair of pairs)
        expect(await drawPoppler(data(await pdf.append(pair)).bytes)).toEqual([
          ...(await drawPoppler(pair[0])),
          ...(await drawPoppler(pair[1])),
        ]);
    });
  }
  test("a group that shows something only while a layer is off", async () => {
    for (const [rule, write] of Object.entries(REVERSED)) {
      const bytes = layerPages(rule, undefined, { memberships: { ...MEMBERSHIPS, [rule]: write } });
      for (const [list, document] of [
        [[listed("x"), bytes], 1],
        [[bytes, plain("b"), listed("x")], 0],
      ] as const)
        expect([rule, refused(await pdf.append(list))]).toMatchObject([rule, { code: "UNSUPPORTED", document }]);
      data(await pdf.append([bytes, plain("b")]));
    }
  });
  test("a view with all layers off counts only for its own file", async () => {
    const off = layerPages(
      "off",
      (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] /D << /BaseState /OFF /ON [${groups[0]}] >> >>`,
    );
    const { layers } = await readPdfjs(data(await pdf.append([off, listed("x")])).bytes);
    expect(Object.entries(layers).flatMap(([layer, isOn]) => (isOn ? [layer] : []))).toEqual([
      "off content",
      "x content",
      "x comment",
      "x pattern",
    ]);
  });
  test("the list for people keeps the groups of both files apart", async () => {
    const grouped = (title: string, order: (groups: readonly string[]) => string) =>
      layerPages(title, (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] /D << /Order [${order(groups)}] >> >>`);
    const bytes = data(
      await pdf.append([grouped("one", ([a, b]) => `${a} [${b}]`), grouped("two", ([a, b]) => `[(title) ${a}] ${b}`), listed("three")]),
    ).bytes;
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const { context, catalog } = document;
    const shape = (value: unknown): unknown => {
      const found = value instanceof PDFRef ? context.lookup(value) : value;
      if (found instanceof PDFArray) return found.asArray().map(shape);
      return found instanceof PDFDict ? (found.lookup(name("Name")) as PDFString).decodeText() : (found as PDFString).decodeText();
    };
    const order = catalog.lookup(name("OCProperties"), PDFDict).lookup(name("D"), PDFDict).get(name("Order"));
    const three = ["content", "form", "comment", "pattern"].map((use) => `three ${use}`);
    expect(shape(order)).toEqual(["one content", ["one form"], [], ["title", "two content"], "two form", ...three]);
  });
});

test("an electronic invoice with other pages behind it", async () => {
  const invoice = everything("invoice");
  const read = await readPdfjs(data(await pdf.append([invoice, plain("terms", 2)])).bytes);
  expect(read.attachments).toEqual((await readPdfjs(invoice)).attachments);
  expect(read.pages).toHaveLength(5);
});

describe("files of the last review", () => {
  test("nothing is lost without a word", async () => {
    const samples = Object.fromEntries(reviewed().map(({ name, bytes }) => [name, bytes]));
    const [above, single, turned, odd] = ["list-above", "one-file-in-place-of-a-list", "turn-as-a-text", "bookmarks-as-a-list"].map(
      (key) => samples[key]!,
    );
    expect(data(await pdf.append([plain("a"), above!])).notices).toEqual(removed(1, "Page.Resources"));
    const { bytes } = data(await pdf.append([single!, single!]));
    const { at, list } = await open(bytes);
    expect(list(at("AF"))).toHaveLength(2);
    for (const wrong of [turned!, odd!])
      expect(refused(await pdf.append([plain("a"), wrong]))).toMatchObject({ code: "DAMAGED", document: 1 });
  });
  for (const [kind, action] of Object.entries(ACTIONS))
    test(`an action keeps its target: ${kind}`, async () => {
      const bytes = withAction(action, "link", 2);
      const before = data(await pdf.append([bytes]));
      expect(before.notices.filter(({ code }) => code === "links_removed")).toEqual([]);
      const { notices } = data(await pdf.append([bytes, plain("b")]));
      // These parts go from every file, and nobody can follow an action of an unknown kind.
      const lost = ["Thread", "GoToDp", "GoTo with a tag", "a kind that nobody knows"].includes(kind);
      expect(notices.some(({ code }) => code === "links_removed")).toBe(lost);
    });
});

describe("what stands in the catalog itself or beside a list", () => {
  const samples = Object.fromEntries(reviewedJoined().map(({ name, bytes }) => [name, bytes]));
  for (const [kind, start] of Object.entries(STARTS))
    test(`the start of the first file stays, direct or not: ${kind}`, async () => {
      const draft = new Draft("indirect");
      draft.page();
      const page = `${draft.page()} 0 R`;
      const action = `${draft.pdf.add(start.replace("PAGE", page))} 0 R`;
      const indirect = draft.build(`/OpenAction ${action} /Dests << /place [${page} /Fit] >>`);
      for (const bytes of [samples[`start-${kind.replace(" ", "-")}`]!, indirect]) {
        const joined = data(await pdf.append([bytes, plain("b")]));
        expect(joined.notices).toEqual([]);
        const { at, get } = await open(joined.bytes);
        const pages = (await PDFDocument.load(joined.bytes, { updateMetadata: false })).getPages();
        const view = kind === "view" || kind === "number" ? at("OpenAction") : at("OpenAction", "D");
        if (kind === "script") expect(contents(joined.bytes)).toContain("app.alert");
        else if (kind === "print") expect(at("OpenAction", "N")).toBe(name("Print"));
        else expect((get(view) as PDFArray).get(0)).toBe(pages[1]!.ref);
        const later = data(await pdf.append([plain("b"), bytes]));
        expect(later.notices).toEqual(removed(1, "OpenAction"));
        expect((await open(later.bytes)).at("OpenAction")).toBeUndefined();
      }
    });
  test("one attached file without a list", async () => {
    const single = samples["one-direct-file"]!;
    for (const list of [
      [single, plain("b")],
      [plain("b"), single],
      [single, single],
    ]) {
      const { bytes, notices } = data(await pdf.append(list));
      expect(notices).toEqual([]);
      const info = await pdf.inspect(bytes);
      expect(info.ok && info.data.protection !== "password" && info.data.attachments.map((file) => file.name)).toEqual(
        list.filter((file) => file === single).map(() => "a.txt"),
      );
    }
  });
  test("what a program added to the list of bookmarks", async () => {
    const [bare, more] = [small("bare", { outlines: "" }), samples["bookmarks-with-more"]!];
    const says = async (...list: Uint8Array[]) => {
      const { bytes, notices } = data(await pdf.append(list));
      const { at, text } = await open(bytes);
      return [text(at("Outlines", "Example")), notices];
    };
    const words = "words beside the bookmarks";
    expect(await says(bare, more)).toEqual([undefined, removed(1, "Outlines.Example")]);
    expect(await says(plain("b"), more, bare)).toEqual([words, []]);
    expect(await says(more, more)).toEqual([words, removed(1, "Outlines.Example")]);
  });
  test("something else in the list of fields", async () => {
    for (const form of ["/Fields [(words)]", "/Fields [42] /SigFlags 3", "/Fields [PAGE]", "/SigFlags (words)"]) {
      const bytes = small("no field", { catalog: `/AcroForm << ${form} >>` });
      expect([form, data(await pdf.append([plain("a"), bytes])).notices]).toEqual([form, removed(1, "AcroForm")]);
    }
    expect(data(await pdf.append([plain("a"), small("empty", { catalog: "/AcroForm << /Fields [] /SigFlags 3 >>" })])).notices).toEqual([]);
  });
  test("two values that only look the same", async () => {
    const info = (words: string) => small("info", {}, { trailer: `/Info << ${words} >>` });
    const pairs = [
      ["/Author (b) /Title (a)", "/Author (b\\) /Title \\(a)"],
      ["/Author (b) /Title (a)", '/Author (b" /Title "a)'],
      ["/Title (/a)", "/Title /a"],
      ["/Title (1)", "/Title 1"],
      ["/Title [(a) (b)]", "/Title [(a b)]"],
      ["/Title [(a) (b)]", '/Title [(a" "b)]'],
      ["/Title [[(a)] (b)]", "/Title [[(a) (b)]]"],
      ["/Title /a#20b", "/Title [/a /b]"],
      // Viewers show both of them in the same way.
      ["/Author <FEFFD800>", "/Author <FEFFD801>"],
      ["/Author <FEFF004100>", "/Author <FEFF004142>"],
      ["/Author <FEFF0078>", "/Author <FEFF0078001B00530045>"],
      ["/Author (x)", "/Author (x\\033SECRET)"],
    ];
    for (const pair of pairs)
      for (const [one, two] of [pair, pair.toReversed()])
        expect([one, two, data(await pdf.append([info(one!), info(two!)])).notices]).toEqual([one, two, removed(1, "Trailer.Info")]);
    expect(data(await pdf.append([info("/Title (a) /Author (b)"), info("/Author <62> /Title (a)")])).notices).toEqual([]);
  });
  test("two names that look the same: a new one for the second, and nothing is lost", async () => {
    const draft = (key: string) => {
      const file = new Draft("key");
      const page = file.page({ annotations: [`<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest ${key} >>`] });
      const attached = file.file("a.txt", key);
      const lists = `/Dests << /Names [${key} [${page} 0 R /Fit]] >> /EmbeddedFiles << /Names [${key} ${attached} 0 R] >>`;
      return file.build(`/Names << ${lists} >>`);
    };
    for (const [seen, hidden] of [
      ["(x)", "<FEFF0078001B00530045>"],
      ["<FEFF007800>", "<FEFF007842>"],
      ["<FEFFD800>", "<FEFFD801>"],
    ] as const) {
      const { bytes, notices } = data(await pdf.append([draft(seen), draft(hidden)]));
      const { attachments, pages } = await readPdfjs(bytes);
      const targets = pages.flatMap((page) => page.annotations.map((item) => item.target));
      expect({ hidden, notices, files: attachments.length, targets }).toEqual({ hidden, notices: [], files: 2, targets: [1, 2] });
    }
  });
  test("the first file loses a part of an entry that a later one has as well", async () => {
    const both = (words: string) => pdf.append([small("one", { catalog: words }), small("two", { catalog: words })]);
    const gone = ["ViewerPreferences.PrintPageRange"];
    const range = data(await both("/ViewerPreferences << /DisplayDocTitle true /PrintPageRange [1 1] >>")).notices;
    expect(range).toEqual([...removed(0, ...gone), ...removed(1, ...gone, "ViewerPreferences")]);
    expect(data(await both("/ViewerPreferences << /DisplayDocTitle true >>")).notices).toEqual([]);
  });
  test("a video by a title that its file does not have", async () => {
    const draft = new Draft("video");
    draft.page({ annotations: ["<< /Type /Annot /Subtype /Movie /T (clip) /Rect [0 0 9 9] /Movie << /F (clip.avi) >> >>"] });
    const video = draft.build();
    const idle = small("idle", { actions: ["<< /S /Movie /T (clip) >>"] });
    const lost = (document: number) => [{ document, code: "links_removed" as const, count: 1 }];
    expect(data(await pdf.append([idle, video])).notices).toEqual(lost(0));
    expect(data(await pdf.append([video, idle])).notices).toEqual(lost(1));
    // Two titles that look the same are not the same. This file could mean its own video or the one of the other file.
    const alike = new Draft("alike");
    const own = alike.pdf.add("<< /Type /Annot /Subtype /Movie /T (x) /Rect [0 0 9 9] /Movie << /F (own.avi) >> >>");
    alike.page({
      annotations: [`${own} 0 R`, "<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /Movie /T <FEFF0078001B00530045> >> >>"],
    });
    expect(data(await pdf.append([alike.build(), video])).notices).toEqual(lost(0));
  });
  test("the first and the last page of a file stay its own", async () => {
    const named = samples["first-and-last-page"]!;
    const { bytes, notices } = data(await pdf.append([named, samples["bookmarks-with-more"]!, named]));
    expect(notices).toEqual([]);
    const { pages, bookmarks } = await readPdfjs(bytes);
    expect(pages.map((page) => page.annotations.map(({ target }) => target))).toEqual([
      [1, 2, undefined],
      [],
      [],
      [],
      [5, 6, undefined],
      [],
    ]);
    expect(bookmarks).toEqual(["0 one of more -> 4", "0 two of more -> 3"]);
  });
  test("words where viewers do not look", async () => {
    // Behind the numbers of a view, which a link names.
    const view = small("view", { catalog: "/Dests << /place [PAGE /XYZ 0 100 1 0 (words)] >>", actions: ["<< /S /GoTo /D /place >>"] });
    const joined = data(await pdf.append([view, plain("b")]));
    expect(joined.notices).toEqual([]);
    expect(contents(joined.bytes).split("(words)")).toHaveLength(3);
    // At a page that the file does not have. The result has one there.
    const labels = small("labels", { catalog: "/PageLabels << /Nums [0 << /S /D >> 2 << /P (words) >>] >>" });
    const labelled = data(await pdf.append([labels, plain("b", 2)]));
    expect(labelled.notices).toEqual(removed(0, "PageLabels.Nums"));
    expect((await readPdfjs(labelled.bytes)).labels).toEqual(["1", "2", "1", "2"]);
    // In a group without layers, beside a layer that nothing uses.
    const draft = new Draft("group");
    draft.page();
    const layer = `${draft.pdf.add("<< /Type /OCG /Name (unused) >>")} 0 R`;
    const group = draft.build(`/OCProperties << /OCGs [${layer}] /D << /Order [${layer} [(words) [(more)]]] >> >>`);
    expect(data(await pdf.append([group, plain("b")])).notices).toEqual([
      ...removed(0, "OCProperties.D"),
      { document: 0, code: "layers_removed", count: 1, layers: ["unused"] },
    ]);
  });
  test("each notice comes once for a file", async () => {
    const listed = layerPages("listed", (groups) => `/OCProperties << /OCGs [null ${groups.join(" ")} null] /D << /OFF [] >> >>`);
    const { notices } = data(await pdf.append([listed, samples["layers-hidden-by-their-use"]!]));
    expect(notices).toEqual([...removed(0, "OCProperties.OCGs"), ...removed(1, "OCProperties.OCGs.Usage")]);
  });
  test("the bookmarks of all files are one chain", async () => {
    const list = ["a", "b", "c"].map((title) => small(title, { outlines: "" }));
    const { at, get } = await open(data(await pdf.append(list)).bytes);
    const found = (from: string, to: string) => {
      const titles: string[] = [];
      for (let item = at("Outlines", from); item instanceof PDFDict; item = get(item.get(name(to))))
        titles.push((item.lookup(name("Title")) as PDFString).decodeText());
      return titles;
    };
    const titles = ["a", "b", "c"].flatMap((title) => [`one of ${title}`, `two of ${title}`]);
    expect(found("First", "Next")).toEqual(titles);
    expect(found("Last", "Prev")).toEqual(titles.toReversed());
  });
});

describe("limits, errors and cancelling", () => {
  const [one, two] = [plain("one", 2), plain("two", 3)];
  test("count for all files together", async () => {
    const size = one.length + two.length;
    data(await pdf.append([one, two], { maxBytes: size, maxPages: 5 }));
    const large = refused(await pdf.append([one, two], { maxBytes: size - 1 }));
    expect(large).toMatchObject({ code: "TOO_LARGE", status: 413 });
    expect(large).not.toHaveProperty("document");
    const long = refused(await pdf.append([one, two], { maxPages: 4 }));
    expect(long).toMatchObject({ code: "TOO_MANY_PAGES", status: 413 });
    expect(long).not.toHaveProperty("document");
    // One file alone is over the limit.
    expect(refused(await pdf.append([one, two], { maxPages: 2 }))).toMatchObject({ code: "TOO_MANY_PAGES", document: 1 });
    expect(refused(await pdf.append([one, two], { maxBytes: two.length - 1 }))).toMatchObject({ code: "TOO_LARGE", document: 1 });
  });
  test("an error names the file", async () => {
    const wrong = {
      DAMAGED: two.slice(0, -200),
      PASSWORD_REQUIRED: protectedFiles().find(({ protection }) => protection === "open")!.bytes,
    };
    for (const [code, bytes] of Object.entries(wrong)) {
      expect(refused(await pdf.append([one, two, bytes]))).toMatchObject({ code, status: 422, document: 2 });
      expect(refused(await pdf.append([bytes, two]))).toMatchObject({ code, document: 0 });
      expect(refused(await pdf.append([bytes]))).toMatchObject({ code, document: 0 });
    }
  });
  test("impossible calls", async () => {
    expect(refused(await pdf.append([]))).toMatchObject({ code: "INVALID_INPUT", status: 400 });
    expect(refused(await pdf.append([one], { maxPages: 0 }))).toMatchObject({ code: "INVALID_INPUT" });
  });
  test("cancelling before and during the work", async () => {
    const before = refused(await pdf.append([one, two], { signal: AbortSignal.abort() }));
    expect(before).toMatchObject({ code: "ABORTED", status: 408 });
    expect(before).not.toHaveProperty("document");
    const control = new AbortController();
    setTimeout(() => control.abort(), 30);
    const during = refused(
      await pdf.append(
        Array.from({ length: 1500 }, () => one),
        { signal: control.signal },
      ),
    );
    expect(during).toMatchObject({ code: "ABORTED" });
  });
  test("very many small files", async () => {
    const count = 1000;
    const all = Array.from({ length: count }, (_, index) => {
      const draft = new Draft(`file ${index}`);
      const page = draft.page();
      const attached = draft.file("same.txt", `content ${index}`, { deflate: false });
      return draft.build(
        `/Names << /EmbeddedFiles << /Names [(same.txt) ${attached} 0 R] >> /Dests << /Names [(same) [${page} 0 R /Fit]] >> >>`,
      );
    });
    const { bytes, notices } = data(await pdf.append(all));
    expect(notices).toEqual([]);
    const info = await pdf.inspect(bytes);
    if (!info.ok || info.data.protection !== "none") throw new Error("not readable");
    expect(info.data.pages).toHaveLength(count);
    expect(info.data.attachments).toHaveLength(count);
    expect(Object.keys((await open(bytes)).places())).toHaveLength(count);
  });
  test("many small files cannot be more work than a large one", async () => {
    const draft = new Draft("long lists");
    draft.page();
    for (let index = 0; index < 5; index++) draft.pdf.add(`[${"0 ".repeat(100_000)}]`);
    const bytes = draft.build("", { compressed: true });
    data(await pdf.append([bytes, bytes]));
    // One file with as many lists is refused as well.
    expect(refused(await pdf.append(Array.from({ length: 10 }, () => bytes)))).toMatchObject({ code: "TOO_LARGE", status: 413 });
  });
  test("the same call gives the same bytes, and other files another ID", async () => {
    const list = [everything("a"), everything("b")];
    const [first, again, other] = [
      data(await pdf.append(list)).bytes,
      data(await pdf.append(list)).bytes,
      data(await pdf.append([list[0]!, everything("c")])).bytes,
    ];
    expect(Buffer.from(first).equals(again)).toBe(true);
    const id = async (bytes: Uint8Array) => String((await open(bytes)).context.trailerInfo.ID);
    expect(await id(first)).not.toBe(await id(other));
  });
});
