import { lightboxRenderers } from "@k2b/ui";
import { Canvas, Disclosure, Lightbox, type LightboxFact, type LightboxItem, Tiles } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { showcase } from "../showcase";

/** Drawings stand in for the photos a server would send. */
const drawing = (shapes: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 160 120">${shapes}</svg>`)}`;
/** What the application knows about a file: the viewer adds its kind, size, and pages, pixels or rows. */
const facts: LightboxFact[] = [
  { label: "Changed on Tuesday, 09:40", value: "12 January 2027", place: "heading" },
  { label: "Changed by", value: "Mira Sample", icon: "ti ti-pencil" },
  { label: "Folder", value: "Projects / Lake house", icon: "ti ti-folder", place: "foot" },
];
const photo = (name: string, src: string): LightboxItem => ({ name, meta: "800 × 600", src, thumbnail: src, downloadUrl: src, facts });
const photos = [
  photo(
    "Lake house.svg",
    drawing(
      '<path fill="#c7e0ee" d="M0 0h160v120H0z"/><path fill="#7d9b86" d="M0 76 44 34l34 34 26-24 56 40v36H0z"/><path fill="#5f8fae" d="M0 92h160v28H0z"/><path fill="#8a4b33" d="M96 66h38v26H96z"/><path fill="#5b3022" d="m90 68 25-20 25 20z"/>',
    ),
  ),
  photo(
    "Kitchen.svg",
    drawing(
      '<path fill="#ece7df" d="M0 0h160v120H0z"/><path fill="#5d4330" d="M0 60h160v6H0z"/><path fill="#a87d52" d="M0 66h160v54H0z"/><path stroke="#5d4330" stroke-width="2" d="M53 66v54M107 66v54"/><circle cx="80" cy="26" r="14" fill="#f3b94d"/>',
    ),
  ),
  photo(
    "Oak sample.svg",
    drawing(
      '<path fill="#c99d66" d="M0 0h160v120H0z"/><path fill="none" stroke="#a5773f" stroke-width="3" d="M0 24q40-12 80 0t80 0M0 52q40 12 80 0t80 0M0 80q40-12 80 0t80 0M0 106q40 10 80 0t80 0"/>',
    ),
  ),
];

/** A page of a PDF with a title and one line of text. */
const page = (title: string, line: string) => {
  const text = `BT /F1 30 Tf 60 750 Td (${title}) Tj /F1 14 Tf 0 -44 Td (${line}) Tj ET`;
  return `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents ${title.length} 0 R/Resources<</Font<</F1 9 0 R>>>>>>endobj
${title.length} 0 obj<</Length ${text.length}>>stream
${text}
endstream endobj`;
};
const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj
3 0 obj${page("Invoice IN-1840", "Falk & Sons, due on 12 December 2026")}
4 0 obj${page("Terms of payment", "Please pay within 14 days.")}
9 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>`;
const invoice: LightboxItem = {
  name: "Invoice IN-1840.pdf",
  meta: "PDF",
  facts,
  load: async () => ({ encoding: "utf8", content: pdf, mediaType: "application/pdf" }),
};
const stock: LightboxItem = {
  name: "Stock.csv",
  meta: "4 rows",
  facts,
  load: async () => ({
    encoding: "utf8",
    content: "Article,Shelf,In stock,Price\nOak board,A 12,48,24.50\nHinge,C 03,320,1.90\nHandle,C 07,86,7.40\nWax,D 01,14,12.00\n",
    mediaType: "text/csv",
  }),
};
const notes: LightboxItem = {
  name: "Notes.md",
  meta: "1 KB",
  facts,
  load: async () => ({
    encoding: "utf8",
    content:
      "# Meeting at the lake house\n\n- The stairs get an oak handrail.\n- **Mira** orders the lamps.\n- Next visit: 12 January 2027",
    mediaType: "text/markdown",
  }),
};
const drawingFile: LightboxItem = { name: "Stairs.dwg", meta: "1.8 MB", downloadUrl: "/files/stairs.dwg", facts };
const folder: LightboxItem[] = [...photos, invoice, stock, notes, drawingFile];

export default showcase(Lightbox, {
  lead: "Shows files large: over the whole page, or in a place of its own.",
  start: { open: true, file: "photos", embedded: true, compact: false },
  options: [
    { name: "file", values: { photos: "Pictures", invoice: "PDF", stock: "Table", notes: "Text", other: "No preview", all: "Every kind" } },
    { name: "embedded", label: "In a pane" },
    { name: "compact", label: "Without a head" },
  ],
  variants: {
    Pictures: {},
    PDF: { file: "invoice" },
    Table: { file: "stock" },
    Text: { file: "notes" },
    "No preview": { file: "other" },
    "In details": { file: "invoice", compact: true },
    "Over the page": { file: "all", open: false, embedded: false },
  },
  opens: "Open",
  classic: true,
  place: "card",
  height: 560,
  example: (p) => {
    const [shown, setShown] = createSignal<number>();
    const files =
      p.file === "photos"
        ? photos
        : p.file === "all"
          ? folder
          : [p.file === "invoice" ? invoice : p.file === "stock" ? stock : p.file === "notes" ? notes : drawingFile];
    return p.embedded ? (
      <Disclosure title="Attachments">
        <Canvas label="Attachments" height={420}>
          <Lightbox embedded compact={p.compact} items={files} initialFit="page" renderers={lightboxRenderers} />
        </Canvas>
      </Disclosure>
    ) : (
      <>
        <Tiles
          label="Attachments"
          variant="media"
          items={files.map((file, index) => ({
            icon: "file",
            title: file.name,
            meta: file.meta,
            image: file.thumbnail,
            onOpen: () => setShown(index),
          }))}
        />
        <Show when={shown() !== undefined}>
          <Lightbox
            items={files}
            index={shown() ?? 0}
            onIndexChange={setShown}
            onClose={() => setShown(undefined)}
            renderers={lightboxRenderers}
          />
        </Show>
      </>
    );
  },
});
