import { Draft } from "./collection";

/**
 * Files that mix many forms by chance: lists of pictures and fonts, comments, fields, actions, tags and layers, each written in one of
 * the ways that programs use, on a page or for several of them. The same seed gives the same file. Nothing here knows what a result
 * must have. `walk.ts` compares it with the file.
 */

/** A small generator with a fixed sequence for each seed. */
const chance = (seed: number) => {
  let state = (seed + 1) * 0x9e3779b1;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return {
    below,
    is: (share: number) => next() < share,
    pick: <T>(list: readonly T[]): T => list[below(list.length)]!,
    some: <T>(list: readonly T[], share: number): T[] => list.filter(() => next() < share),
  };
};
const PAGES = 3;

export type Mixed = { bytes: Uint8Array; pages: number[] };
export const mixed = (seed: number): Mixed => {
  const { below, is, pick, some } = chance(seed);
  const draft = new Draft("mixed");
  const { pdf } = draft;
  let count = 0;
  const mark = (kind: string) => `${kind} ${seed}-${++count}`;
  const add = (body: string) => `${pdf.add(body)} 0 R`;
  /** A value that stands here, or as an object of its own. */
  const placed = (body: string) => (/^\d+ 0 R$/.test(body) || is(0.5) ? body : add(body));
  const list = (items: readonly string[]) => placed(`[${items.join(" ")}]`);
  const reserved = () => {
    const number = pdf.reserve();
    return { ref: `${number} 0 R`, set: (body: string) => pdf.set(number, body) };
  };
  const pages = Array.from({ length: PAGES }, () => pdf.reserve());
  const page = () => `${pick(pages)} 0 R`;

  // Pictures and fonts. Later ones can draw earlier ones, and look for them in a list of their own or in the one around them.
  const FORM = "/Type /XObject /Subtype /Form /BBox [0 0 90 90]";
  const pictures: { key: string; ref: string }[] = [];
  const fonts = Array.from({ length: 4 }, (_, index) => ({
    key: `Font${index}`,
    ref: add(`<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Mark (${mark("font")}) >>`),
  }));
  const group = (key: string, items: readonly { key: string; ref: string }[]) =>
    items.length > 0 ? `/${key} ${placed(`<< ${items.map((item) => `/${item.key} ${item.ref}`).join(" ")} >>`)}` : "";
  const resources = (xobjects: typeof pictures, texts: typeof fonts, more = "") =>
    placed(`<< ${group("XObject", xobjects)} ${group("Font", texts)} ${more} >>`);
  for (let index = 0; index < 6; index++) {
    const drawn = some(pictures, 0.3);
    const own =
      drawn.length === 0 || is(0.7) ? `/Resources ${resources([...new Set([...drawn, ...some(pictures, 0.2)])], some(fonts, 0.3))}` : "";
    const content = `% ${mark("picture")}\n${drawn.map(({ key }) => `/${key} Do`).join(" ")}`;
    pictures.push({ key: `Pic${index}`, ref: `${pdf.stream(`${FORM} ${own}`, content)} 0 R` });
  }
  const picture = () => pick(pictures).ref;
  const layers = Array.from({ length: 3 }, () => add(`<< /Type /OCG /Name (${mark("layer")}) >>`));

  const style = () => `/DA (/${pick(fonts).key} 9 Tf 0 g)`;
  const texts = () => resources(some(pictures, 0.3), some(fonts, 0.6));
  const shared = resources(pictures, fonts);
  const defaults = () => `/DR ${is(0.5) ? shared : texts()}`;
  const look = () => {
    const [draws, writes] = [some(pictures, 0.2), some(fonts, 0.3)];
    const content = `% ${mark("look")}\n${draws.map(({ key }) => `/${key} Do`).join(" ")} BT ${writes.map(({ key }) => `/${key} 9 Tf`).join(" ")} (a) Tj ET`;
    return `/AP << /N ${pdf.stream(`${FORM} ${is(0.7) ? `/Resources ${resources(draws, writes)}` : ""}`, content)} 0 R >>`;
  };

  const annotations: string[][] = pages.map(() => []);
  const comments: string[] = [];
  const action = (depth = 0): string => {
    const kinds: (() => string)[] = [
      () => `/S /GoTo /D [${page()} /Fit]`,
      () => `/S /GoTo /D [${page()} /XYZ 1 2 0]`,
      () => `/S /URI /URI (https://example.com/${mark("site").replace(" ", "/")})`,
      () => `/S /SetOCGState /State [/${pick(["ON", "OFF", "Toggle"])} ${pick(layers)}]`,
      () => (is(0.5) ? `/S /JavaScript /JS (${mark("script")})` : `/S /JavaScript /JS ${pdf.stream("", mark("script"))} 0 R`),
      ...(comments.length > 0 ? [() => `/S /Hide /T ${is(0.5) ? pick(comments) : list(some(comments, 0.5))}`] : []),
    ];
    const follow = depth < 3 && is(0.6);
    const next = follow ? `/Next ${is(0.5) ? action(depth + 1) : list(Array.from({ length: 1 + below(3) }, () => action(depth + 1)))}` : "";
    return placed(`<< ${pick(kinds)()} ${next} >>`);
  };
  for (let index = 0; index < 8; index++) {
    const own = pick(annotations);
    const comment = reserved();
    const popup = is(0.4) ? reserved() : undefined;
    const kind = pick(["FreeText", "Stamp", "Square", "Text", "Link", "Highlight"]);
    const parts = [
      `/Type /Annot /Subtype /${kind} /Rect [9 9 60 30] /Contents (${mark("comment")})`,
      is(0.4) ? defaults() : "",
      is(0.5) ? style() : "",
      is(0.4) ? look() : "",
      comments.length > 0 && is(0.2) ? `/IRT ${pick(comments)}` : "",
      kind === "Link" ? (is(0.6) ? `/A ${action()}` : `/Dest [${page()} /Fit]`) : "",
      is(0.2) ? `/OC ${pick(layers)}` : "",
      popup ? `/Popup ${popup.ref}` : "",
    ];
    if (is(0.2)) own.push(`<< ${parts.join(" ").replace(/\/Popup \d+ 0 R/, "")} >>`);
    comment.set(`<< ${parts.join(" ")} >>`);
    popup?.set(`<< /Type /Annot /Subtype /Popup /Parent ${comment.ref} /Mark (${mark("window")}) ${is(0.3) ? "/Rect [9 9 60 30]" : ""} >>`);
    own.push(comment.ref, ...(popup && is(0.7) ? [popup.ref] : []));
    comments.push(comment.ref);
  }

  // Fields with up to three levels. The list of fonts and the text style can stand in any of them.
  const field = (depth: number, above?: string): string => {
    const own = reserved();
    const isPlace = depth === 2 || is(0.3);
    const entries = [
      `/T (${mark("field")}) /FT /Tx /V (${mark("value")})`,
      above ? `/Parent ${above}` : "",
      is(0.4) ? defaults() : "",
      is(0.4) ? style() : "",
    ];
    if (isPlace) {
      const place = `/Type /Annot /Subtype /Widget /Rect [9 9 60 30] ${is(0.5) ? look() : ""} ${is(0.2) ? `/AA << /K ${action()} >>` : ""}`;
      own.set(`<< ${entries.join(" ")} ${place} >>`);
      pick(annotations).push(own.ref);
    } else own.set(`<< ${entries.join(" ")} /Kids ${list(Array.from({ length: 1 + below(3) }, () => field(depth + 1, own.ref)))} >>`);
    return own.ref;
  };
  const fields = Array.from({ length: below(4) }, () => field(0));
  const form = `/AcroForm << /Fields ${list(fields)} ${is(0.6) ? defaults() : ""} ${is(0.6) ? style() : ""} >>`;

  // Tags. Content has a page of its own, the one of the tag, or that of a tag above. Rarely, it has none, or one that is not there.
  const ids: string[] = [];
  const links = annotations.flat().filter((value) => value.endsWith(" R"));
  const tag = (depth: number, inherited: boolean): string => {
    const own = reserved();
    const named = !inherited || is(0.3) ? is(0.7) : false;
    const hasPage = inherited || named;
    const parts: (() => string)[] = [
      ...(hasPage || is(0.08) ? [() => `${below(9)}`] : []),
      ...(is(0.05) ? [() => "<< /Type /MCR /Pg 9998 0 R /MCID 3 >>"] : []),
      () => `<< /Type /MCR /Pg ${page()} /MCID ${below(9)} >>`,
      ...(links.length > 0 ? [() => `<< /Type /OBJR ${is(0.5) ? `/Pg ${page()}` : ""} /Obj ${pick(links)} >>`] : []),
      () => `<< /Type /OBJR /Pg ${page()} /Obj ${picture()} >>`,
      () => `<< /Type /MCR /Pg ${page()} /Stm ${picture()} /MCID ${below(9)} >>`,
      () => "null",
      ...(hasPage ? [() => "<< /Type /OBJR /Obj 9999 0 R >>"] : []),
      ...(depth < 3 ? [() => tag(depth + 1, hasPage), () => tag(depth + 1, hasPage), () => tag(depth + 1, hasPage)] : []),
    ];
    const kids = Array.from({ length: below(4) }, () => placed(pick(parts)()));
    const k = kids.length === 1 && is(0.5) ? `/K ${kids[0]}` : kids.length === 0 && is(0.5) ? "" : `/K ${list(kids)}`;
    const id = is(0.4) ? mark("heading") : undefined;
    const headers = ids.length > 0 && is(0.4) ? `/Headers ${list(some(ids, 0.6).map((text) => `(${text})`))}` : "";
    own.set(
      `<< /Type /StructElem /S /${pick(["P", "Figure", "TD", "TH", "Span"])} ${named ? `/Pg ${page()}` : ""} ${k} ${id ? `/ID (${id})` : ""} ${
        headers ? `/A ${is(0.5) ? placed(`<< /O /Table ${headers} >>`) : `[${placed(`<< /O /Table ${headers} >>`)} 0]`}` : ""
      } ${is(0.6) ? `/${pick(["Alt", "ActualText", "E", "T"])} (${mark("tag")})` : ""} >>`,
    );
    if (id) {
      ids.push(id);
      headings.push(`(${id}) ${own.ref}`);
    }
    return own.ref;
  };
  const headings: string[] = [];
  const tags = Array.from({ length: below(6) }, () => tag(0, false));
  const tree = `/StructTreeRoot << /Type /StructTreeRoot /K ${list(tags)} ${headings.length > 0 ? `/IDTree << /Names [${headings.sort().join(" ")}] >>` : ""} >>`;

  // The pages share one list, or each has its own. What they draw stands in it.
  const oneList = is(0.5);
  const state = `/ExtGState << /State0 << /SMask << /S /Luminosity /G ${picture()} >> >> >>`;
  const properties = `/Properties << ${layers.map((layer, index) => `/Layer${index} ${layer}`).join(" ")} >>`;
  const all = resources(pictures, fonts, `${state} ${properties}`);
  for (const [index, number] of pages.entries()) {
    const [draws, writes, shows] = [some(pictures, 0.25), some(fonts, 0.4), some([0, 1, 2], 0.3)];
    const content = [
      ...draws.map(({ key }) => `/${key} Do`),
      ...writes.map(({ key }) => `BT /${key} 9 Tf (a) Tj ET`),
      ...shows.map((layer) => `/OC /Layer${layer} BDC EMC`),
      is(0.2) ? "/State0 gs" : "",
    ].join("\n");
    draft.page({ content, annotations: annotations[index], entries: is(0.3) ? `/AA << /O ${action()} >>` : "" }, number);
    const own = pdf.objects[number]!;
    const missing = `${state} ${properties}`;
    const listed =
      oneList || is(0.2)
        ? all
        : resources([...new Set([...draws, ...some(pictures, 0.3)])], [...new Set([...writes, ...some(fonts, 0.2)])], missing);
    own.body = own.body.replace(/\/Resources << \/Font << [^>]*>> >>/, `/Resources ${listed}`).replace("BT /F1", "BT /Font0");
  }
  const bookmarks = Array.from({ length: below(4) }, reserved);
  const root = reserved();
  for (const [index, item] of bookmarks.entries())
    item.set(
      `<< /Title (${mark("bookmark")}) /Parent ${root.ref} ${is(0.5) ? `/Dest [${page()} /Fit]` : `/A ${action()}`} ${index > 0 ? `/Prev ${bookmarks[index - 1]!.ref}` : ""} ${bookmarks[index + 1] ? `/Next ${bookmarks[index + 1]!.ref}` : ""} >>`,
    );
  root.set(
    `<< /Type /Outlines /Count ${bookmarks.length} ${bookmarks.length > 0 ? `/First ${bookmarks[0]!.ref} /Last ${bookmarks.at(-1)!.ref}` : ""} >>`,
  );
  const catalog = [
    form,
    is(0.8) ? tree : "",
    `/Outlines ${root.ref}`,
    is(0.5) ? `/OpenAction ${action()}` : "",
    is(0.3) ? `/AA << /WC ${action()} >>` : "",
    `/OCProperties << /OCGs ${list(layers)} /D << /Order ${list(layers)} /OFF ${list(some(layers, 0.3))} >> >>`,
  ];
  const numbers = pages.map((_, index) => index + 1);
  const chosen = some(numbers, 0.5);
  return { bytes: draft.build(catalog.join(" ")), pages: chosen.length % PAGES === 0 ? [pick(numbers)] : chosen };
};
