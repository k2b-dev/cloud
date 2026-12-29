import { Draft } from "./collection";
import { openPdfjs, visibleOn } from "./readers";

/**
 * Every way in which a list of layers, a view and content can fit together or not. `L` and `M` are layers that content uses, `X` is one
 * that nothing uses, `N` is a reference to nothing, and `U` is a layer that does not say that it is one.
 */
export const LISTS: Readonly<Record<string, string | undefined>> = {
  "no list": undefined,
  "an empty list": "",
  "only null": "null",
  "only a reference to nothing": "N",
  "only an unused layer": "X",
  "the used layers": "L M",
  "a layer twice": "L M L",
  "one of the used layers": "M",
  "null and the used layers": "null L M",
  "a reference to nothing and the used layers": "N L M",
  "the used layers and null": "L M null",
};
export const VIEWS: Readonly<Record<string, string | undefined>> = {
  "no view": undefined,
  "an empty view": "",
  "a view with a layer off": "/OFF [L]",
  "a view with all layers off": "/BaseState /OFF",
};
const group = (words: string) => `<< /Type /OCMD ${words} >>`;
const POLICIES = ["", "/P /AnyOn", "/P /AllOn", "/P /AnyOff", "/P /AllOff"];
/** What the content belongs to. `isPlain`: it shows when all layers are on, so no viewer needs to know about a list. */
export const CONTENTS: Readonly<Record<string, { belongs: string; isPlain?: boolean }>> = {
  "a layer": { belongs: "L", isPlain: true },
  ...Object.fromEntries(
    Object.entries({
      none: "[]",
      one: "[L]",
      "one without a list": "L",
      several: "[L M]",
      "one and nothing": "[L N]",
      nothing: "[N]",
    }).flatMap(([members, list]) =>
      POLICIES.map((policy) => [
        `a group with ${members}${policy && `, ${policy.slice(4)}`}`,
        {
          belongs: group(`/OCGs ${list} ${policy}`),
          isPlain: ["one", "one without a list", "several"].includes(members) && !policy.includes("Off"),
        },
      ]),
    ),
  ),
  "a group without an entry for members": { belongs: group("") },
  ...Object.fromEntries(
    Object.entries({
      And: "[/And L M]",
      Or: "[/Or L [/And M]]",
      Not: "[/Not L]",
      "Not Not": "[/Not [/Not L]]",
      "And Not": "[/And L [/Not M]]",
      "Not Or without members": "[/Not [/Or]]",
      nothing: "[]",
      "Or with nothing": "[/Or L N]",
      "And with nothing": "[/And L [/Or N]]",
      "Not nothing": "[/Not N]",
    }).map(([title, rule]) => [`a rule: ${title}`, { belongs: group(`/VE ${rule}`), isPlain: ["And", "Or"].includes(title) }]),
  ),
  "a rule beside an empty group": { belongs: group("/OCGs [] /VE [/And L]") },
  "a rule beside a group": { belongs: group("/OCGs [L] /VE [/Or L M]"), isPlain: true },
  "a layer as a rule beside an empty group": { belongs: group("/OCGs [] /VE L") },
  nothing: { belongs: "N" },
  "a group in the content itself": { belongs: "inline" },
};

/** A page with content that belongs to this, and a link that switches the layer `L`. */
export const layered = (list: string | undefined, view: string | undefined, belongs: string, title = "own") => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const layers: Record<string, string> = { N: "9999 0 R" };
  for (const key of ["L", "M", "X"]) layers[key] = `${pdf.add(`<< /Type /OCG /Name (${key} of ${title}) >>`)} 0 R`;
  layers.U = `${pdf.add(`<< /Name (U of ${title}) >>`)} 0 R`;
  const write = (words: string) => words.replace(/\b[LMNUX]\b/g, (key) => layers[key]!);
  const isInline = belongs === "inline";
  const number = draft.page({
    content: `/OC ${isInline ? "<< /Type /OCMD /OCGs [] >>" : "/Own"} BDC 0 0 9 9 re f EMC`,
    annotations: [`<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /SetOCGState /State [/OFF ${layers.L}] >> >>`],
  });
  if (!isInline) {
    const page = pdf.objects[number]!;
    page.body = page.body.replace("/Resources <<", `/Resources << /Properties << /Own ${write(belongs)} >>`);
  }
  const parts = [list === undefined ? "" : `/OCGs [${write(list)}]`, view === undefined ? "" : `/D << ${write(view)} >>`];
  return draft.build(list === undefined && view === undefined ? "" : `/OCProperties << ${parts.join(" ")} >>`);
};

/** What pdf.js shows of the layers on each page, and whether the links there switch a layer. */
export const readLayers = async (bytes: Uint8Array) => {
  const pdf = await openPdfjs(bytes);
  try {
    const config = await pdf.getOptionalContentConfig();
    const pages: { isShown: boolean; switches: boolean }[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const links = (await page.getAnnotations()) as { setOCGState?: { state: string[] } }[];
      const switches = links.some((link) => link.setOCGState?.state.some((id) => config.getGroup(id)));
      // pdf.js shows a part whose group it cannot read.
      pages.push({ isShown: (await visibleOn(page, config)).every(Boolean), switches });
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
};

/** A group that is written into the content, in everything that has content. Nothing but the content names it there. */
const INLINE = "/OC << /Type /OCMD /OCGs [] >> BDC 0 0 9 9 re f EMC";
const BOX = "/BBox [0 0 9 9]";
const FORM = `/Type /XObject /Subtype /Form ${BOX}`;
type Place = { content: string; own?: [kind: string, value: (stream: (entries: string) => string) => string]; annotation?: string };
export const PLACES: Readonly<Record<string, Place>> = {
  "the page": { content: INLINE },
  "a form without resources": { content: "/Own Do", own: ["XObject", (stream) => stream(FORM)] },
  "a form with resources": { content: "/Own Do", own: ["XObject", (stream) => stream(`${FORM} /Resources << >>`)] },
  "a pattern": {
    content: "/Pattern cs /Own scn 0 0 9 9 re f",
    own: [
      "Pattern",
      (stream) => `${stream(`/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /XStep 9 /YStep 9 ${BOX} /Resources << >>`)}`,
    ],
  },
  "a mask": {
    content: "/Own gs 0 0 9 9 re f",
    own: [
      "ExtGState",
      (stream) => `<< /SMask << /S /Luminosity /G ${stream(`${FORM} /Group << /S /Transparency /CS /DeviceGray >>`)} >> >>`,
    ],
  },
  "a letter": {
    content: "BT /Own 9 Tf (a) Tj ET",
    own: [
      "Font",
      (stream) =>
        `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [0.1 0 0 0.1 0 0] /FirstChar 97 /LastChar 97 /Widths [9] /Encoding << /Differences [97 /a] >> /CharProcs << /a ${stream("")} >> >>`,
    ],
  },
  "the look of a comment": { content: "", annotation: FORM },
};
export const inside = ({ content, own, annotation }: Place) => {
  const draft = new Draft("inside");
  const stream = (entries: string) => `${draft.pdf.stream(entries, INLINE)} 0 R`;
  const look = annotation && `<< /Type /Annot /Subtype /Square /F 4 /Rect [0 0 9 9] /AP << /N ${stream(annotation)} >> >>`;
  const page = draft.pdf.objects[draft.page({ content, annotations: look ? [look] : [] })]!;
  if (own) {
    const [kind, value] = own;
    page.body = page.body.replace(
      "/Font <<",
      kind === "Font" ? `/Font << /Own ${value(stream)}` : `/${kind} << /Own ${value(stream)} >> /Font <<`,
    );
  }
  return draft.build("");
};
