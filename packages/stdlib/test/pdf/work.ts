import { Draft } from "./collection";

/** Files of a few kilobytes up to a few megabytes that repeat their parts so often that a simple reader would run for hours. */

const times = (count: number, write: (index: number) => string) => Array.from({ length: count }, (_, index) => write(index)).join(" ");
const RESOURCES = "/Resources <<";
/** Two pages, and page 1 uses the layer. */
const withLayer = (draft: Draft) => {
  const layer = `${draft.pdf.add("<< /Type /OCG /Name (layer) >>")} 0 R`;
  draft.page({ content: "/OC /Mine BDC EMC" });
  draft.page();
  const page = draft.pdf.objects[draft.pages[0]!]!;
  page.body = page.body.replace(RESOURCES, `${RESOURCES} /Properties << /Mine ${layer} >>`);
  return layer;
};
/** Lists of layers, each with the one before it twice. */
const doubling = (levels: number, item: (list: string) => string) => (draft: Draft) => {
  const layer = withLayer(draft);
  let list = `${draft.pdf.add(`[${layer}]`)} 0 R`;
  for (let level = 0; level < levels; level++) list = `${draft.pdf.add(`[${item(list)}]`)} 0 R`;
  return `/OCProperties << /OCGs [${layer} ${draft.pdf.add("<< /Type /OCG /Name (other) >>")} 0 R] /D << /Order ${list} >> >>`;
};
export const WORK: Record<string, (draft: Draft) => string> = {
  ...Object.fromEntries(
    [22, 26, 30].map((levels) => [`${levels} groups of layers in each other`, doubling(levels, (list) => `${list} ${list}`)]),
  ),
  ...Object.fromEntries(
    [25_000, 200_000].map((count) => [
      `one layer ${count} times in the order`,
      (draft: Draft) => {
        const layer = withLayer(draft);
        const other = `${draft.pdf.add("<< /Type /OCG /Name (other) >>")} 0 R`;
        return `/OCProperties << /OCGs [${layer} ${other}] /D << /Order [${times(count, () => `${layer} ${other}`)}] >> >>`;
      },
    ]),
  ),
  ...Object.fromEntries(
    [25_000, 100_000].map((count) => [
      `${count} names of one picture for fields`,
      (draft: Draft) => {
        const picture = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", " ")} 0 R`;
        const list = `${draft.pdf.add(`<< ${times(count, (index) => `/P${index} ${picture}`)} >>`)} 0 R`;
        draft.page();
        const page = draft.pdf.objects[draft.page()]!;
        page.body = page.body.replace(RESOURCES, `${RESOURCES} /XObject ${list}`);
        return `/AcroForm << /Fields [] /DR << /XObject ${list} >> >>`;
      },
    ]),
  ),
  "40,000 videos with one title": (draft) => {
    const video = "<< /Type /Annot /Subtype /Movie /Rect [0 0 9 9] /T (title) /Movie << /F (a.avi) >> >>";
    draft.page({ annotations: ["<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /Movie /T (title) >> >>"] });
    draft.page({ annotations: [times(40_000, () => video)] });
    return "";
  },
  "20,000 actions for 40,000 videos with one title": (draft) => {
    const video = "<< /Type /Annot /Subtype /Movie /Rect [0 0 9 9] /T (title) /Movie << /F (a.avi) >> >>";
    const link = (index: number) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /Movie /T (title) /N ${index} >> >>`;
    draft.page({ annotations: [times(20_000, link)] });
    draft.page({ annotations: [times(40_000, () => video)] });
    return "";
  },
  "a field with a name of 400,000 dots": (draft) => {
    const field = (name: string) => `<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /FT /Tx /T (${name}) >>`;
    draft.page({ annotations: [field("a"), "<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /ResetForm /Fields [(b)] >> >>"] });
    draft.page({ annotations: [field(".".repeat(400_000))] });
    return "";
  },
  "4,000 fields that share 50,000 fonts": (draft) => {
    const fonts = `${draft.pdf.add(`<< ${times(50_000, (index) => `/P${index} ${draft.font} 0 R`)} >>`)} 0 R`;
    const place = `/Type /Annot /Subtype /Widget /Rect [0 0 9 9] /FT /Tx /DR << /Font ${fonts} >>`;
    draft.page({ annotations: [times(4000, (index) => `<< ${place} /T (${index}) >>`)] });
    draft.page();
    return "";
  },
  "4,000 looks with 50,000 names": (draft) => {
    const look = `${draft.pdf.stream(
      "/Type /XObject /Subtype /Form /BBox [0 0 9 9]",
      times(50_000, (index) => `/${index}`),
    )} 0 R`;
    const place = `/Type /Annot /Subtype /Widget /Rect [0 0 9 9] /FT /Tx /AP << /N ${look} >>`;
    draft.page({ annotations: [times(4000, (index) => `<< ${place} /T (${index}) >>`)] });
    draft.page();
    return `/AcroForm << /Fields [] /DR << /Font << /F1 ${draft.font} 0 R >> >> >>`;
  },
  "4,000 parts of an old page tree that share a list": (draft) => {
    const list = `${draft.pdf.add(`[${"0 ".repeat(100_000)}]`)} 0 R`;
    draft.page({ entries: `/PieceInfo << /Mine [${times(4000, (index) => `<< /Type /Pages /N ${index} /Kids ${list} >>`)}] >>` });
    draft.page();
    return "";
  },
  "a comment on 1,000 pages with 20,000 tags": (draft) => {
    const comment = `${draft.pdf.add("<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] >>")} 0 R`;
    for (let page = 0; page < 1000; page++) draft.page({ annotations: [comment] });
    const tag = `<< /S /Annot /K << /Type /OBJR /Obj ${comment} >> >>`;
    return `/StructTreeRoot << /Type /StructTreeRoot /K [${times(20_000, () => tag)}] >>`;
  },
  "1,000 pages that share a name of 1,000,000 letters in their content": (draft) => {
    const long = "a".repeat(1_000_000);
    const [start, end] = [draft.pdf.stream("", `/${long}`, true), draft.pdf.stream("", `${long} Do`, true)];
    for (let page = 0; page < 1000; page++) {
      const object = draft.pdf.objects[draft.page()]!;
      object.body = object.body.replace(/\/Contents \d+ 0 R/, `/Contents [${start} 0 R ${end} 0 R]`);
    }
    return "";
  },
  "10,000 pictures that share a color with a long name": (draft) => {
    const color = `${draft.pdf.add(`/${"a".repeat(400_000)}`)} 0 R`;
    const picture = () =>
      `${draft.pdf.stream(`/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Group << /S /Transparency /CS ${color} >>`, " ")} 0 R`;
    draft.page({ content: times(10_000, (index) => `/P${index} Do`) });
    const page = draft.pdf.objects[draft.pages[0]!]!;
    page.body = page.body.replace(RESOURCES, `${RESOURCES} /XObject << ${times(10_000, (index) => `/P${index} ${picture()}`)} >>`);
    draft.page();
    return "";
  },
  "a chain of 3,000 levels of pages, each with a list": (draft) => {
    draft.page();
    draft.page();
    const [first, second] = draft.pages as [number, number];
    draft.pages.pop();
    let below = first;
    for (let level = 0; level < 3000; level++)
      below = draft.pdf.add(`<< /Type /Pages /Count 1 /Kids [${below} 0 R] /Resources << /Font << >> >> >>`);
    draft.pages[0] = below;
    draft.pages.push(second);
    return "";
  },
};

/**
 * 1,000 empty pages, and a part of the document that each file of a `split` gets once more. `true`: a `split` into single pages is
 * refused, because it would take minutes with a few times as many pages.
 */
export const SHARED: Record<string, { write: (draft: Draft) => string; refused: boolean }> = {
  "a list of 5,000 numbers": { write: () => `[${"0 ".repeat(5000)}]`, refused: false },
  "a list of 90,000 numbers": { write: () => `[${"0 ".repeat(90_000)}]`, refused: true },
  "a text of 1,000,000 letters": { write: () => `(${"a".repeat(1_000_000)})`, refused: true },
  "1,000 dictionaries": { write: () => `[${times(1000, () => "<< /A 0 >>")}]`, refused: true },
  "1,000 objects": { write: (draft) => `[${times(1000, () => `${draft.pdf.add("[0]")} 0 R`)}]`, refused: true },
};
export const SHARED_PAGES = 1000;
export const sharedFile = (kind: string): Uint8Array => {
  const draft = new Draft("shared");
  for (let page = 0; page < SHARED_PAGES; page++) draft.pages.push(draft.pdf.add(`<< /Type /Page /Parent ${draft.tree} 0 R >>`));
  return draft.build(`/MarkInfo << /X ${SHARED[kind]!.write(draft)} >>`, { compressed: true });
};

export const workFile = (kind: string): Uint8Array => {
  const draft = new Draft("work");
  return draft.build(WORK[kind]!(draft), { compressed: true });
};

/** An ordinary form that somebody filled in and joined many times. Every page has fields of its own. */
export const longForm = (pages: number, fields: number): Uint8Array => {
  const draft = new Draft("form");
  const all: string[] = [];
  for (let page = 0; page < pages; page++) {
    const number = draft.pdf.reserve();
    const own = Array.from({ length: fields }, (_, index) => {
      const entries = `/FT /Tx /T (page ${page + 1} field ${index + 1}) /V (value ${index}) /P ${number} 0 R`;
      return `${draft.pdf.add(`<< /Type /Annot /Subtype /Widget /Rect [9 9 60 30] ${entries} >>`)} 0 R`;
    });
    draft.pdf.set(number, `<< /Type /Page /Parent ${draft.tree} 0 R /MediaBox [0 0 595 842] /Annots [${own.join(" ")}] >>`);
    draft.pages.push(number);
    all.push(...own);
  }
  return draft.build(`/AcroForm << /Fields [${all.join(" ")}] >>`, { compressed: true });
};
