import { Draft, type Sample } from "./collection";

/** What an action can name. Every file here has all of it under the same names. */
export type Named = Record<"page" | "video" | "comment" | "layer" | "field" | "thread" | "bead" | "part" | "sound", string>;
type Outcome = "stays" | "goes";
/**
 * Every kind of action, with what it names. `alone`: what becomes of it beside another file if its own file has the target. `idle`: the
 * same if its file has nothing under this name, but the other one does. `later`: if that is something else in a later file.
 */
export type Act = { kind: string; action: (target: Named) => string; alone: Outcome; idle?: Outcome; later?: Outcome };
const inside = (words: string) => () => `/S /GoToE /D [0 /Fit] ${words}`;
export const ACTS: readonly Act[] = [
  { kind: "GoTo, a page by reference", action: ({ page }) => `/S /GoTo /D [${page} /Fit]`, alone: "stays" },
  { kind: "GoTo, a page by number", action: () => "/S /GoTo /D [1 /Fit]", alone: "stays", idle: "goes" },
  { kind: "GoTo, a place by text", action: () => "/S /GoTo /D (same)", alone: "stays", idle: "goes" },
  { kind: "GoTo, a place by name", action: () => "/S /GoTo /D /same", alone: "stays", idle: "goes" },
  { kind: "GoTo without a target", action: () => "/S /GoTo", alone: "stays" },
  { kind: "GoToR", action: () => "/S /GoToR /F (other.pdf) /D [1 /Fit]", alone: "stays" },
  { kind: "GoToR without a file", action: () => "/S /GoToR /D [1 /Fit]", alone: "goes" },
  { kind: "GoToR, no such file", action: () => "/S /GoToR /F 9999 0 R /D [1 /Fit]", alone: "goes" },
  { kind: "GoToE by key", action: inside("/T << /R /C /N (same.txt) >>"), alone: "stays", idle: "goes" },
  { kind: "GoToE by named place", action: inside("/T << /R /C /P (same) /A 0 >>"), alone: "stays", idle: "goes" },
  { kind: "GoToE by page number", action: inside("/T << /R /C /P 1 /A 0 >>"), alone: "stays", idle: "goes" },
  { kind: "GoToE, further down", action: inside("/T << /R /C /N (same.txt) /T << /R /C /N (same.txt) >> >>"), alone: "goes" },
  {
    kind: "GoToE, down, up and down",
    action: inside("/T << /R /C /N (same.txt) /T << /R /P /T << /R /C /N (same.txt) >> >> >>"),
    alone: "goes",
  },
  { kind: "GoToE, down and up", action: () => "/S /GoToE /D [1 /Fit] /T << /R /C /N (same.txt) /T << /R /P >> >>", alone: "goes" },
  { kind: "GoToE, up", action: inside("/T << /R /P /T << /R /C /N (same.txt) >> >>"), alone: "goes" },
  { kind: "GoToE without a way", action: () => "/S /GoToE /D [1 /Fit]", alone: "goes" },
  { kind: "GoToE, up with a key", action: inside("/T << /R /P /N (same.txt) >>"), alone: "goes" },
  { kind: "GoToE by key, no such other file", action: inside("/F 9999 0 R /T << /R /C /N (same.txt) >>"), alone: "stays", idle: "goes" },
  { kind: "GoToE in another file", action: inside("/F (other.pdf) /T << /R /C /N (same.txt) >>"), alone: "stays" },
  { kind: "GoToDp", action: ({ part }) => `/S /GoToDp /Dp ${part}`, alone: "goes" },
  { kind: "GoToDp without a part", action: () => "/S /GoToDp", alone: "goes" },
  { kind: "Launch", action: () => "/S /Launch /F (other.txt)", alone: "stays" },
  { kind: "Thread by reference", action: ({ thread, bead }) => `/S /Thread /D ${thread} /B ${bead}`, alone: "goes" },
  { kind: "Thread by number", action: () => "/S /Thread /D 0", alone: "goes" },
  { kind: "Thread by title", action: () => "/S /Thread /D (same)", alone: "goes" },
  { kind: "Thread by title, no such file", action: () => "/S /Thread /F 9999 0 R /D (same)", alone: "goes" },
  { kind: "Thread in another file", action: () => "/S /Thread /F (other.pdf) /D (same)", alone: "stays" },
  { kind: "URI", action: () => "/S /URI /URI (https://example.org/a)", alone: "stays" },
  { kind: "URI, relative", action: () => "/S /URI /URI (a.html)", alone: "stays", idle: "stays" },
  { kind: "Sound", action: ({ sound }) => `/S /Sound /Sound ${sound}`, alone: "stays" },
  { kind: "Movie by reference", action: ({ video }) => `/S /Movie /Annotation ${video}`, alone: "stays" },
  { kind: "Movie by title", action: () => "/S /Movie /T (same)", alone: "stays", idle: "goes" },
  { kind: "Hide by reference", action: ({ comment }) => `/S /Hide /T ${comment}`, alone: "stays" },
  { kind: "Hide by name", action: () => "/S /Hide /T (same)", alone: "stays", idle: "stays", later: "goes" },
  { kind: "Hide by names", action: () => "/S /Hide /T [(same)]", alone: "stays", idle: "stays", later: "goes" },
  ...["FirstPage", "LastPage", "NextPage", "PrevPage", "Print", "GoBack"].map(
    (command): Act => ({ kind: `Named ${command}`, action: () => `/S /Named /N /${command}`, alone: "stays" }),
  ),
  { kind: "Named with an unknown name", action: () => "/S /Named /N /toString", alone: "goes" },
  { kind: "SubmitForm", action: () => "/S /SubmitForm /F (https://example.org)", alone: "stays", later: "goes" },
  { kind: "SubmitForm by name", action: () => "/S /SubmitForm /F (https://example.org) /Fields [(same)]", alone: "stays", later: "goes" },
  { kind: "ResetForm", action: () => "/S /ResetForm", alone: "stays", later: "goes" },
  { kind: "ResetForm by name", action: () => "/S /ResetForm /Fields [(same)]", alone: "stays", later: "goes" },
  { kind: "ImportData", action: () => "/S /ImportData /F (data.fdf)", alone: "stays", later: "goes" },
  { kind: "SetOCGState", action: ({ layer }) => `/S /SetOCGState /State [/OFF ${layer}]`, alone: "stays", idle: "goes" },
  { kind: "Rendition", action: ({ comment }) => `/S /Rendition /OP 0 /AN ${comment} /R << /S /MR >>`, alone: "stays" },
  { kind: "Trans", action: () => "/S /Trans /Trans << /S /Fade >>", alone: "stays" },
  { kind: "GoTo3DView", action: ({ comment }) => `/S /GoTo3DView /TA ${comment} /V /F`, alone: "stays" },
  { kind: "JavaScript", action: () => "/S /JavaScript /JS (app.beep\\(\\))", alone: "stays" },
  { kind: "RichMediaExecute", action: ({ comment }) => `/S /RichMediaExecute /TA ${comment} /CMD << /C (play) >>`, alone: "stays" },
  { kind: "an unknown kind", action: () => "/S /toString /What (same)", alone: "goes" },
  { kind: "no kind", action: () => "/D (same)", alone: "goes" },
];

/** Where an action can stand, and the entry of the document that a later file loses with it. */
export const SPOTS: Readonly<Record<string, string | undefined>> = {
  link: undefined,
  bookmark: undefined,
  "events of the page": undefined,
  "events of a comment": undefined,
  "events of a field": undefined,
  "start of the document": "OpenAction",
  "events of the document": "AA",
  "behind a script of the document": "Names.JavaScript",
  "behind another action": undefined,
  "behind another action, in a list": undefined,
};
/**
 * Two pages with everything that an action can name, and one action. `has`: the names lead to something. Without that, the file has
 * no place, attached file, video, layer and field with such a name, and only one page.
 */
export const acting = (
  title: string,
  {
    act,
    spot = "link",
    has = true,
    form = false,
    isDirect = true,
  }: { act?: Act; spot?: string; has?: boolean; form?: boolean; isDirect?: boolean } = {},
) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const ref = (body: string) => `${pdf.add(body)} 0 R`;
  const [one, two] = [pdf.reserve(), pdf.reserve()];
  const own = has ? two : one;
  const word = has ? "same" : "different";
  const annotation = (entries: string) => ref(`<< /Type /Annot /F 4 /Rect [20 20 40 40] ${entries} >>`);
  const attached = `${draft.file(`${word}.txt`, `attached to ${title}`)} 0 R`;
  const pin = annotation(`/Subtype /FileAttachment /FS ${draft.file("pin.txt", `pinned to ${title}`)} 0 R`);
  const [thread, bead, parts] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  pdf.set(thread, `<< /Type /Thread /F ${bead} 0 R /I << /Title (same) >> >>`);
  pdf.set(bead, `<< /Type /Bead /T ${thread} 0 R /N ${bead} 0 R /V ${bead} 0 R /P ${own} 0 R /R [0 0 9 9] >>`);
  const part = ref(`<< /Type /DPart /Parent ${parts} 0 R /Start ${own} 0 R >>`);
  pdf.set(parts, `<< /Type /DPart /DParts [[${part}]] >>`);
  const layer = ref(`<< /Type /OCG /Name (layer of ${title}) >>`);
  const target: Named = {
    page: `${own} 0 R`,
    video: annotation(`/Subtype /Movie /T (${word}) /Movie << /F (film of ${title}.avi) >>`),
    comment: annotation(`/Subtype /Square /NM (same) /Contents (comment of ${title})`),
    layer,
    field: annotation(`/Subtype /Widget /FT /Tx /T (${word}) /TU (field of ${title})`),
    thread: `${thread} 0 R`,
    bead: `${bead} 0 R`,
    part,
    sound: `${pdf.stream("/Type /Sound /R 8000", `sound of ${title}`)} 0 R`,
  };
  const written = act && `<< ${act.action(target)} >>`;
  const body = written && (isDirect ? written : ref(written));
  const web = (next: string) => `<< /S /URI /URI (https://example.org/) /Next ${next} >>`;
  const at = (where: string, text: (body: string) => string) => (body && spot === where ? text(body) : "");
  const link = annotation(
    `/Subtype /Link ${at("link", (it) => `/A ${it}`)} ${at("behind another action", (it) => `/A ${web(it)}`)} ${at("behind another action, in a list", (it) => `/A ${web(`[<< /S /Named /N /Print >> ${it}]`)}`)} ${at("events of a comment", (it) => `/AA << /E ${it} >>`)}`,
  );
  const acts = annotation(`/Subtype /Widget /FT /Tx /T (acts) ${at("events of a field", (it) => `/AA << /F ${it} >>`)}`);
  const page = (number: number, annotations: string[], entries = "") => {
    draft.page({ content: "/OC /Layer BDC 0 0 9 9 re f EMC", annotations, entries }, number);
    const object = pdf.objects[number]!;
    object.body = object.body.replace("/Resources <<", `/Resources << /Properties << /Layer ${layer} >>`);
  };
  const shown = [target.video, target.comment, ...(form ? [target.field, acts] : [])];
  page(
    one,
    has ? [link] : [pin, link, ...shown],
    at("events of the page", (it) => `/AA << /O ${it} >>`),
  );
  if (has) page(two, [pin, ...shown]);
  const root = pdf.reserve();
  const item = ref(`<< /Title (bookmark of ${title}) /Parent ${root} 0 R ${at("bookmark", (it) => `/A ${it}`)} >>`);
  pdf.set(root, `<< /Type /Outlines /First ${item} /Last ${item} /Count 1 >>`);
  const script = (it: string) => `/JavaScript << /Names [(run) << /S /JavaScript /JS (var a = 1;) /Next ${it} >>] >>`;
  const view = `[${own} 0 R /Fit]`;
  return draft.build(
    [
      `/Outlines ${root} 0 R /Threads [${thread} 0 R] /DPartRoot << /Type /DPartRoot /DPartRootNode ${parts} 0 R >>`,
      `/Dests << /${word} ${view} >>`,
      `/Names << /Dests << /Names [(${word}) ${view}] >> /EmbeddedFiles << /Names [(${word}.txt) ${attached}] >> ${at("behind a script of the document", script)} >>`,
      has ? `/OCProperties << /OCGs [${layer}] /D << /Order [${layer}] >> >> /URI << /Base (https://example.org/${title}/) >>` : "",
      form ? `/AcroForm << /Fields [${target.field} ${acts}] >>` : "",
      at("start of the document", (it) => `/OpenAction ${it}`),
      at("events of the document", (it) => `/AA << /WC ${it} >>`),
    ].join(" "),
  );
};

/** Actions that a review found to do something else in the result, for the collection. */
export const reviewedActs = (): Sample[] => {
  const find = (kind: string) => ACTS.find((act) => act.kind === kind)!;
  return [
    { name: "action-of-the-document", bytes: acting("closing", { act: find("GoTo, a page by number"), spot: "events of the document" }) },
    { name: "action-behind-a-script", bytes: acting("script", { act: find("Named LastPage"), spot: "behind a script of the document" }) },
    { name: "jump-down-up-and-down", bytes: acting("jump", { act: find("GoToE, down, up and down") }) },
    { name: "layers-without-a-list", bytes: acting("layer", { act: find("SetOCGState"), has: false }) },
  ];
};
