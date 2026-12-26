import type { Tool } from "../tool";
import PdfEditor from "./PdfEditor.island";

export const pdfPages: Tool = {
  id: "pdf",
  icon: "file-type-pdf",
  category: "documents",
  text: {
    de: { name: "PDF bearbeiten", description: "Seiten ansehen, umstellen und drehen und mehrere PDF-Dateien zu einer zusammenfügen." },
    en: { name: "Edit PDF", description: "See, reorder, and rotate pages, and put several PDF files together into one." },
  },
  keywords: [
    "pdf",
    "merge",
    "combine",
    "join",
    "append",
    "rotate",
    "reorder",
    "sort",
    "pages",
    "seiten",
    "zusammenfügen",
    "zusammenführen",
    "verbinden",
    "anhängen",
    "drehen",
    "sortieren",
    "umsortieren",
  ],
  // pdf.js and its scanned-page decoders run in workers from `blob:` addresses
  wasmWorker: true,
  page: (site) => <PdfEditor site={site} />,
};
